import { prisma } from '@/config/database';
import { getDefaultInstance } from '@/core/extensions/registry';
import { PluginConfigDecryptionError } from '@/core/extensions/shared/config-crypto';
import { PluginPackageResolutionError, setPluginPackageRegistryVersion } from '@/core/storage/current-plugin-package';
import { resetPluginState } from './plugin-state';
import { recordPluginFailure } from './failure';

type WarmInstance = (slug: string, installationId: string) => Promise<unknown>;

/** Own process-local reconciliation without importing the runtime that warms instances. */
export function createRegistryRefresh(warmPluginInstanceRuntime: WarmInstance) {
  let reconciledVersion: number | null = null;
  let inFlight: Promise<Map<string, unknown>> | null = null;
  let resetEpoch = 0;

  async function ensurePluginRegistryFresh(slug?: string): Promise<void> {
    while (true) {
      const settings = await prisma.systemSettings.findUnique({
        where: { id: 'system' },
        select: { pluginRegistryVersion: true },
      });
      const version = settings?.pluginRegistryVersion ?? 0;
      setPluginPackageRegistryVersion(version);
      if (reconciledVersion === version && !inFlight) return;
      if (inFlight) {
        const failures = await inFlight;
        if (slug && failures.has(slug)) throw failures.get(slug);
        continue;
      }
      const epoch = resetEpoch;
      const operation = reconcileAllPluginState();
      inFlight = operation;
      try {
        const currentFailures = await operation;
        if (resetEpoch === epoch) {
          reconciledVersion = version;
        }
        if (slug && currentFailures.has(slug)) throw currentFailures.get(slug);
      } finally {
        if (inFlight === operation) inFlight = null;
      }
    }
  }

  function resetPluginRegistryFreshness(): void {
    resetEpoch++;
    reconciledVersion = null;
  }

  async function reconcilePluginState(slug: string): Promise<void> {
    const pluginPackage = await prisma.pluginInstall.findUnique({ where: { slug } });
    const installation = await getDefaultInstance(slug);
    await resetPluginState(slug);
    if (!pluginPackage || pluginPackage.deletedAt || !installation || installation.deletedAt || !installation.enabled) return;
    try {
      await warmPluginInstanceRuntime(slug, installation.id);
    } catch (error) {
      if (!(error instanceof PluginConfigDecryptionError)) throw error;
      await recordPluginFailure(slug, error, 'config', installation.id);
    }
  }

  async function reconcileAllPluginState(): Promise<Map<string, unknown>> {
    const packages = await prisma.pluginInstall.findMany({ select: { slug: true, zipHash: true } });
    const failures = new Map<string, unknown>();
    await Promise.all(packages.map(async ({ slug, zipHash }) => {
      try {
        await reconcilePluginState(slug);
      } catch (error) {
        const current = await prisma.pluginInstall.findUnique({ where: { slug }, select: { zipHash: true } });
        failures.set(slug, current?.zipHash !== zipHash
          ? new PluginPackageResolutionError('PLUGIN_PACKAGE_UNAVAILABLE', 503, slug)
          : error);
        console.error('Plugin reconciliation failed', { slug, error });
        try {
          await recordPluginFailure(slug, error, 'reconcile');
        } catch (recordError) {
          console.error('Plugin reconciliation failure recording failed', { slug, error: recordError });
        }
      }
    }));
    return failures;
  }

  async function loadEnabledPluginRuntimes(): Promise<void> {
    const packages = await prisma.pluginInstall.findMany({ where: { deletedAt: null }, select: { slug: true } });
    for (const pluginPackage of packages) {
      const installation = await getDefaultInstance(pluginPackage.slug);
      if (!installation?.enabled || installation.deletedAt) continue;
      try {
        await warmPluginInstanceRuntime(pluginPackage.slug, installation.id);
      } catch (error) {
        await recordPluginFailure(pluginPackage.slug, error, 'startup');
      }
    }
  }

  return { ensurePluginRegistryFresh, resetPluginRegistryFreshness, reconcilePluginState, loadEnabledPluginRuntimes };
}
