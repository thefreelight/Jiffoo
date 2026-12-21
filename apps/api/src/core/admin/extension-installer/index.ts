/**
 * Extension Installer Service
 * 
 * Unified extension installer entry point, supporting ZIP installation for plugins.
 * Based on docs/agentra-001-core-v1-product-charter.md
 */

import { isInstalledPublisherVerified } from '@/core/extensions/runtime/plugin-signing-policy';
import { Readable } from 'stream';
import {
  IExtensionInstaller,
  ExtensionKind,
  ExtensionSource,
  InstallResult,
  UninstallResult,
  InstalledExtensionMeta,
} from '@/core/extensions/shared/types';
import { pluginFsInstaller } from './plugin-fs-installer';
import { pluginPackageStore } from '@/core/storage/plugin-package-store';
import { createHash } from 'node:crypto';
import { pluginPackageBlobStore, type PluginPackageBlobMetadata } from '@/core/storage/plugin-package-blob-store';
import { readPluginZipEntries, PLUGIN_MAX_ZIP_SIZE } from 'shared/plugin-signing';
import { prisma } from '@/config/database';
import { redactPluginFailure } from './plugin-failure';
import { getPluginManifestIssues, isPluginManifest } from '@jiffoo/shared';
import { listInstalledPluginPackages, type InstalledPluginPackageProjection } from '@/core/extensions/registry';
import { declaredServicePermissions } from '@/core/extensions/registry';

// Re-export types
export * from '@/core/extensions/shared/types';

function parseJsonArray(value: unknown): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string')
        : [];
    } catch {
      return [];
    }
  }
  return [];
}

function getManifestResponse(pkg: InstalledPluginPackageProjection) {
  const issues = getPluginManifestIssues(pkg.manifestJson);
  if (issues.length > 0 || !isPluginManifest(pkg.manifestJson)) {
    return { manifestError: { issues } };
  }
  return { manifestJson: pkg.manifestJson };
}

async function packageState(pkg: InstalledPluginPackageProjection): Promise<InstalledExtensionMeta['packageState']> {
  if ('manifestError' in getManifestResponse(pkg)) return { status: 'corrupt', code: 'PLUGIN_PACKAGE_CORRUPT' };
  if (!pkg.zipHash) return { status: 'unavailable', code: 'PLUGIN_PACKAGE_UNAVAILABLE' };
  if (!/^[a-f0-9]{64}$/.test(pkg.zipHash)) return { status: 'corrupt', code: 'PLUGIN_PACKAGE_CORRUPT' };
  if (pkg.source === 'builtin') {
    return await pluginPackageStore.get(pkg.slug, pkg.zipHash)
      ? { status: 'available', code: null } : { status: 'unavailable', code: 'PLUGIN_PACKAGE_UNAVAILABLE' };
  }
  const blob = await pluginPackageBlobStore.get(pkg.slug, pkg.zipHash);
  if (!blob) return { status: 'unavailable', code: 'PLUGIN_PACKAGE_UNAVAILABLE' };
  try {
    const bytes = Buffer.from(blob.bytes);
    if (blob.sizeBytes !== bytes.length || createHash('sha256').update(bytes).digest('hex') !== pkg.zipHash) {
      return { status: 'corrupt', code: 'PLUGIN_PACKAGE_CORRUPT' };
    }
    readPluginZipEntries(bytes, pkg.trustLevel === 'unsigned');
    return { status: 'available', code: null };
  } catch {
    return { status: 'corrupt', code: 'PLUGIN_PACKAGE_CORRUPT' };
  }
}

async function listedPackageState(pkg: InstalledPluginPackageProjection, metadata: Map<string, PluginPackageBlobMetadata>): Promise<InstalledExtensionMeta['packageState']> {
  if ('manifestError' in getManifestResponse(pkg)) return { status: 'corrupt', code: 'PLUGIN_PACKAGE_CORRUPT' };
  if (!pkg.zipHash) return { status: 'unavailable', code: 'PLUGIN_PACKAGE_UNAVAILABLE' };
  if (!/^[a-f0-9]{64}$/.test(pkg.zipHash)) return { status: 'corrupt', code: 'PLUGIN_PACKAGE_CORRUPT' };
  if (pkg.source === 'builtin') return packageState(pkg);
  const blob = metadata.get(pkg.slug);
  if (!blob) return { status: 'unavailable', code: 'PLUGIN_PACKAGE_UNAVAILABLE' };
  if (blob.sizeBytes !== blob.actualBytes || blob.sizeBytes <= 0 || blob.sizeBytes > PLUGIN_MAX_ZIP_SIZE) {
    return { status: 'corrupt', code: 'PLUGIN_PACKAGE_CORRUPT' };
  }
  return { status: 'available', code: null };
}

/**
 * The last recorded failure of every default installation of the given slugs.
 *
 * One read covers every slug of the listing, instead of one read per package.
 */
async function lastRecordedErrors(slugs: string[]) {
  const recorded = new Map<string, { id: string; lastFailureAt: Date | null; lastFailureMessage: string | null }>();
  if (!slugs.length) return recorded;
  const rows = await prisma.pluginInstallation.findMany({
    where: { pluginSlug: { in: slugs }, instanceKey: 'default' },
    select: { id: true, pluginSlug: true, lastFailureAt: true, lastFailureMessage: true },
  });
  for (const row of rows) recorded.set(row.pluginSlug, {
    id: row.id, lastFailureAt: row.lastFailureAt, lastFailureMessage: row.lastFailureMessage,
  });
  return recorded;
}

async function lastRecordedError(slug: string) {
  const recorded = (await lastRecordedErrors([slug])).get(slug);
  return {
    lastFailureAt: recorded?.lastFailureAt ?? null,
    lastFailureMessage: !recorded || recorded.lastFailureMessage === null
      ? null : await redactPluginFailure(slug, recorded.lastFailureMessage, recorded.id),
  };
}

/**
 * Unified extension installer implementation
 */
export class ExtensionInstaller implements IExtensionInstaller {
  /**
   * Install extension from ZIP
   * 
   * Internally performs three steps:
   * 1. Extract to correct directory - destination path determined by kind
   * 2. Read and validate manifest.json
   * 3. Save metadata - .installed.json
   */
  async installFromZip(kind: ExtensionKind, zipStream: Readable, options?: import('@/core/extensions/shared/types').PluginInstallOptions): Promise<InstallResult> {
    switch (kind) {
      case 'plugin': {
        const plugin = await pluginFsInstaller.install(zipStream, options);
        return {
          kind,
          name: plugin.name,
          trustLevel: plugin.trustLevel,
          warnings: plugin.warnings ?? [],
          slug: plugin.slug,
          version: plugin.version,
          source: plugin.source,
          fsPath: plugin.fsPath,
          publisherId: plugin.publisherId ?? null,
          publisherName: plugin.publisherName ?? null,
          publisherVerified: plugin.publisherVerified ?? false,
          signingRoot: plugin.signingRoot ?? null,
          publisherCertificateFingerprint: plugin.publisherCertificateFingerprint ?? null,
        };
      }
      default:
        throw new Error(`Unknown extension kind: ${kind}`);
    }
  }

  /**
   * Uninstall extension
   */
  async uninstall(kind: ExtensionKind, slug: string): Promise<UninstallResult> {
    switch (kind) {
      case 'plugin': {
        // CRITICAL: Use soft delete (consistent with routes behavior)
        const { PluginManagementService } = await import('@/core/admin/plugin-management/service');
        await PluginManagementService.uninstallPlugin(slug);
        break;
      }
      default:
        throw new Error(`Unknown extension kind: ${kind}`);
    }
    return { kind, slug, success: true };
  }

  /**
   * List installed extensions
   */
  async listInstalled(kind: ExtensionKind, state: 'active' | 'removed' = 'active'): Promise<InstalledExtensionMeta[]> {
    switch (kind) {
      case 'plugin': {
        // Read from DB instead of disk scan (exclude soft-uninstalled packages from admin list)
        const packages = (await listInstalledPluginPackages({ includeDeleted: state === 'removed' }))
          .filter((pkg) => state === 'removed' ? Boolean(pkg.deletedAt) : !pkg.deletedAt);
        const metadata = new Map((await pluginPackageBlobStore.headMany(packages
          .filter(pkg => pkg.source !== 'builtin' && /^[a-f0-9]{64}$/.test(pkg.zipHash ?? ''))
          .map(pkg => ({ slug: pkg.slug, zipHash: pkg.zipHash! })))).map(blob => [blob.pluginSlug, blob]));
        const recordedFailures = await lastRecordedErrors(packages.map(pkg => pkg.slug));
        return Promise.all(packages.map(async (pkg) => {
          const recorded = recordedFailures.get(pkg.slug);
          return {
          id: pkg.id,
          slug: pkg.slug,
          name: pkg.name,
          version: pkg.version,
          description: pkg.description || '',
          category: pkg.category || 'general',
          runtimeType: 'internal-fastify',
          entryModule: pkg.entryModule || undefined,
          source: pkg.source as ExtensionSource,
          packageState: await listedPackageState(pkg, metadata),
          lastFailureAt: recorded?.lastFailureAt ?? null,
          lastFailureMessage: !recorded || recorded.lastFailureMessage === null
            ? null : await redactPluginFailure(pkg.slug, recorded.lastFailureMessage, recorded.id),
          deletedAt: pkg.deletedAt,
          permissions: parseJsonArray(pkg.permissions),
          servicePermissions: declaredServicePermissions(pkg.manifestJson),
          author: pkg.author || undefined,
          authorUrl: pkg.authorUrl || undefined,
          installedAt: pkg.installedAt,
          updatedAt: pkg.updatedAt,
          zipHash: pkg.zipHash || undefined,
          ...getManifestResponse(pkg),
          trustLevel: pkg.trustLevel,
          publisherId: pkg.publisherId,
          publisherName: pkg.publisherName,
          publisherVerified: isInstalledPublisherVerified(pkg),
          signingRoot: pkg.signingRoot as 'official' | 'test' | null,
          publisherCertificateFingerprint: pkg.publisherCertificateFingerprint,
          };
        }));
      }
      default:
        throw new Error(`Unknown extension kind: ${kind}`);
    }
  }

  /**
   * Get extension details
   */
  async getInstalled(kind: ExtensionKind, slug: string): Promise<InstalledExtensionMeta | null> {
    switch (kind) {
      case 'plugin': {
        // Read from DB instead of disk (filters deletedAt=null)
        const { PluginManagementService } = await import('@/core/admin/plugin-management/service');
        const pkg = await PluginManagementService.getPluginPackage(slug);
        if (!pkg) {
          return null;
        }
        return {
          id: pkg.id,
          slug: pkg.slug,
          name: pkg.name,
          version: pkg.version,
          description: pkg.description || '',
          category: pkg.category || 'general',
          runtimeType: 'internal-fastify',
          entryModule: pkg.entryModule || undefined,
          source: pkg.source as ExtensionSource,
          packageState: await packageState(pkg),
          ...await lastRecordedError(pkg.slug),
          deletedAt: pkg.deletedAt,
          permissions: parseJsonArray(pkg.permissions),
          servicePermissions: declaredServicePermissions(pkg.manifestJson),
          author: pkg.author || undefined,
          authorUrl: pkg.authorUrl || undefined,
          installedAt: pkg.installedAt,
          updatedAt: pkg.updatedAt,
          zipHash: pkg.zipHash || undefined,
          ...getManifestResponse(pkg),
          trustLevel: pkg.trustLevel,
          publisherId: pkg.publisherId,
          publisherName: pkg.publisherName,
          publisherVerified: isInstalledPublisherVerified(pkg),
          signingRoot: pkg.signingRoot as 'official' | 'test' | null,
          publisherCertificateFingerprint: pkg.publisherCertificateFingerprint,
        };
      }
      default:
        throw new Error(`Unknown extension kind: ${kind}`);
    }
  }
}

/** Singleton instance */
export const extensionInstaller = new ExtensionInstaller();

// Export sub-installer for direct invocation.
export { pluginFsInstaller } from './plugin-fs-installer';
