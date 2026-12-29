import { createWorkerEventDelivery } from '@/worker-events';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import path from 'path';
import os from 'os';
import { promises as fs } from 'fs';
import { createHash } from 'node:crypto';
import { getTestPrisma } from '../helpers/db';
import { pluginPackageStore } from '@/core/storage/plugin-package-store';
import { clearTestPluginCache } from '../helpers/plugin-cache';
import { pageZip } from '../fixtures/plugin-pages';
import { pluginPackageBlobStore } from '@/core/storage/plugin-package-blob-store';
import { PluginManagementService } from '@/core/admin/plugin-management/service';
import { listProviders, resolveSingleProvider } from '@/core/extensions/registry';
import { warmPluginInstanceRuntime, callContract, handlePluginGateway, resetPluginRegistryFreshness, loadEnabledPluginRuntimes } from '@/core/extensions/runtime/plugin-runtime';
import Fastify from 'fastify';
import Redis from 'ioredis';
import { env } from '@/config/env';
import { sharedProtection, pluginProtectionScope } from '@/infra/shared-protection';
import { hasEventHandler } from '@/core/extensions/runtime/contract-v1-runtime';
import { emitEvent, syncEventSubscriptions } from '@/infra/events/emit';
const protectionRedis = new Redis(env.REDIS_URL);

const prisma = getTestPrisma();

describe('Plugin lifecycle reconciliation', () => {
  afterAll(() => { protectionRedis.disconnect(); sharedProtection.close(); });
  const slugs: string[] = [];
  const sourceDirectories: string[] = [];
  const markerPaths: string[] = [];
  const eventIds: string[] = [];

  afterEach(async () => {
    await prisma.eventDelivery.deleteMany({ where: { eventId: { in: eventIds } } });
    await prisma.eventRecord.deleteMany({ where: { id: { in: eventIds.splice(0) } } });
    await Promise.all(slugs.splice(0).map(async (slug) => {
      const installations = await prisma.pluginInstallation.findMany({ where: { pluginSlug: slug } });
      for (const installation of installations) {
        const keys = await protectionRedis.keys(`jiffoo:protection:plugin:{${installation.id}:*`);
        if (keys.length) await protectionRedis.del(...keys);
      }
      await prisma.pluginInstallation.deleteMany({ where: { pluginSlug: slug } });
      await prisma.pluginInstall.deleteMany({ where: { slug } });
      await clearTestPluginCache(slug);
    }));
    await Promise.all(sourceDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
    await Promise.all(markerPaths.splice(0).map((marker) => fs.rm(marker, { force: true })));
    resetPluginRegistryFreshness();
  });

  async function createPlugin(slug: string, source: string, enabled = true, contracts: Array<{ name: string; version: number }> = [], lifecycle?: { onDisable?: boolean }): Promise<string> {
    slugs.push(slug);
    const sourceDirectory = await fs.mkdtemp(path.join(os.tmpdir(), '.plugin-lifecycle-reconciliation-'));
    sourceDirectories.push(sourceDirectory);
    await fs.mkdir(path.join(sourceDirectory, 'server'), { recursive: true });
    const manifest = {
      schemaVersion: 1,
      slug,
      name: slug,
      version: '1.0.0',
      description: 'Plugin lifecycle reconciliation test',
      author: 'test-suite',
      runtimeType: 'internal-fastify',
      hostProtocol: 'internal-fastify-v1',
      entryModule: 'server/index.js',
      permissions: [],
      contracts,
      lifecycle,
      subscriptions: source.includes('ctx.events.subscribe') ? [{ type: 'order.created' as const, version: 1 as const }] : [],
    };
    await fs.writeFile(path.join(sourceDirectory, 'manifest.json'), JSON.stringify(manifest), 'utf-8');
    await fs.writeFile(path.join(sourceDirectory, 'server', 'index.js'), source, 'utf-8');
    const bytes = await pageZip([
      { path: 'manifest.json', content: Buffer.from(JSON.stringify(manifest)) },
      { path: 'server/index.js', content: Buffer.from(source) },
    ]);
    const zipHash = createHash('sha256').update(bytes).digest('hex');
    await pluginPackageStore.put(slug, zipHash, sourceDirectory);
    await prisma.pluginInstall.create({
      data: { slug, name: slug, version: '1.0.0', runtimeType: 'internal-fastify', source: 'local-zip', zipHash, manifestJson: manifest },
    });
    await prisma.$transaction(tx => pluginPackageBlobStore.put(tx, slug, zipHash, bytes));
    await prisma.$transaction((tx) => syncEventSubscriptions(tx, slug, manifest.subscriptions));
    const installation = await prisma.pluginInstallation.create({
      data: { pluginSlug: slug, instanceKey: 'default', enabled },
    });
    return installation.id;
  }

  it('K: disable and enable switch the shared protection generation and load a fresh runtime', async () => {
    const slug = `reconcile-${Date.now().toString(36)}`.slice(0, 30);
    const installationId = await createPlugin(slug, `
module.exports = {
  manifest: { id: ${JSON.stringify(slug)}, version: '1.0.0', contract: 'v1' },
  register(ctx) { ctx.events.subscribe('order.created', 1, () => undefined); },
};`);

    await warmPluginInstanceRuntime(slug, installationId);
    expect(hasEventHandler(installationId, 'order.created', 1)).toBe(true);
    const original = await prisma.pluginInstallation.findUniqueOrThrow({ where: { id: installationId } });
    const scope = pluginProtectionScope(installationId, original.protectionGeneration);
    for (let index = 0; index < 10; index += 1) {
      const permit = await sharedProtection.breaker(scope);
      await sharedProtection.result(permit!, false);
    }
    expect(await sharedProtection.breaker(scope)).toBeNull();
    expect((await sharedProtection.rate(`${scope}:http`, 60000, 1)).allowed).toBe(true);
    expect((await sharedProtection.rate(`${scope}:http`, 60000, 1)).allowed).toBe(false);

    await PluginManagementService.updateInstance(installationId, { enabled: false });
    expect(hasEventHandler(installationId, 'order.created', 1)).toBe(false);
    const disabled = await prisma.pluginInstallation.findUniqueOrThrow({ where: { id: installationId } });
    expect(disabled.protectionGeneration).toBe(original.protectionGeneration + 1n);
    await PluginManagementService.updateInstance(installationId, { enabled: true });
    expect(hasEventHandler(installationId, 'order.created', 1)).toBe(true);
    const enabled = await prisma.pluginInstallation.findUniqueOrThrow({ where: { id: installationId } });
    const next = pluginProtectionScope(installationId, enabled.protectionGeneration);
    expect(enabled.protectionGeneration).toBe(original.protectionGeneration + 2n);
    expect(await sharedProtection.breaker(next)).not.toBeNull();
    expect((await sharedProtection.rate(`${next}:http`, 60000, 1)).allowed).toBe(true);
  });

  it('I: the real HTTP gateway enforces its shared 60-per-minute quota without recording plugin failures', async () => {
    const slug = `http-limit-${Date.now().toString(36)}`.slice(0, 30);
    const id = await createPlugin(slug, `module.exports = { register(ctx) { ctx.http.route({ method: 'GET', path: '/check', handler: () => ({ ok: true }) }); } };`);
    const app = Fastify();
    app.get('/plugin/:slug/check', (request, reply) => handlePluginGateway(request as any, reply, '/check', app));
    try {
      for (let i = 0; i < 60; i++) expect((await app.inject(`/plugin/${slug}/check`)).statusCode).toBe(200);
      const response = await app.inject(`/plugin/${slug}/check`);
      expect(response.statusCode).toBe(429); expect(Number(response.headers['retry-after'])).toBeGreaterThan(0);
      expect((await prisma.pluginInstallation.findUniqueOrThrow({ where: { id } })).lastFailureMessage).toBeNull();
    } finally { await app.close(); }
  });

  it('L: configuration, uninstall and restore advance generation while failed enable does not', async () => {
    const slug = `gen-path-${Date.now().toString(36)}`.slice(0, 30);
    const id = await createPlugin(slug, 'module.exports = { register() {} };');
    await PluginManagementService.updateInstance(id, { config: { value: 1 } });
    expect((await prisma.pluginInstallation.findUniqueOrThrow({ where: { id } })).protectionGeneration).toBe(1n);
    await PluginManagementService.uninstallPlugin(slug);
    await PluginManagementService.restorePlugin(slug);
    expect((await prisma.pluginInstallation.findUniqueOrThrow({ where: { id } })).protectionGeneration).toBe(3n);
    const brokenSlug = `gen-fail-${Date.now().toString(36)}`.slice(0, 30);
    const broken = await createPlugin(brokenSlug, 'module.exports = {};', false);
    await expect(PluginManagementService.updateInstance(broken, { enabled: true })).rejects.toThrow();
    expect((await prisma.pluginInstallation.findUniqueOrThrow({ where: { id: broken } })).protectionGeneration).toBe(0n);
  });
  it('M: disabled contract rejection never records a plugin failure or consumes breaker samples', async () => {
    const slug = `disabled-gen-${Date.now().toString(36)}`.slice(0, 30);
    const id = await createPlugin(slug, 'module.exports = { register() {} };', false);
    await expect(callContract(slug, 'shipping', 1, 'quote', {})).rejects.toThrow('not enabled');
    const row = await prisma.pluginInstallation.findUniqueOrThrow({ where: { id } });
    expect(row.lastFailureMessage).toBeNull();
    expect(await protectionRedis.zcard(`${pluginProtectionScope(id, row.protectionGeneration)}:failures`)).toBe(0);
  });
  it('L3: a real disable transaction failure preserves protectionGeneration and enabled state', async () => {
    const slug = `disable-rollback-${Date.now().toString(36)}`.slice(0, 30);
    const id = await createPlugin(slug, 'module.exports = { register() {} };');
    const original = await prisma.pluginInstallation.findUniqueOrThrow({ where: { id } });
    const settings = await prisma.systemSettings.upsert({ where: { id: 'system' }, create: { id: 'system' }, update: {} });
    try {
      await prisma.systemSettings.update({ where: { id: 'system' }, data: { pluginRegistryVersion: 2147483647 } });
      await expect(PluginManagementService.updateInstance(id, { enabled: false })).rejects.toThrow(/22003/);
      const after = await prisma.pluginInstallation.findUniqueOrThrow({ where: { id } });
      expect(after.enabled).toBe(true); expect(after.protectionGeneration).toBe(original.protectionGeneration);
      expect((await prisma.systemSettings.findUniqueOrThrow({ where: { id: 'system' } })).pluginRegistryVersion).toBe(2147483647);
    } finally {
      await prisma.systemSettings.update({ where: { id: 'system' }, data: { pluginRegistryVersion: settings.pluginRegistryVersion } });
    }
  });

  it('rejects an enable when runtime loading fails without changing the database state', async () => {
    const slug = `load-fail-${Date.now().toString(36)}`.slice(0, 30);
    const installationId = await createPlugin(slug, 'module.exports = {};', false);

    await expect(PluginManagementService.updateInstance(installationId, { enabled: true })).rejects.toThrow('Plugin runtime failed to load');
    expect((await prisma.pluginInstallation.findUnique({ where: { id: installationId } }))?.enabled).toBe(false);
  });

  it('rejects a raw Fastify plugin entry and records the load failure', async () => {
    const slug = `raw-entry-${Date.now().toString(36)}`.slice(0, 30);
    const installationId = await createPlugin(slug, 'module.exports = async function plugin() {};');

    await loadEnabledPluginRuntimes();

    const installation = await prisma.pluginInstallation.findUnique({ where: { id: installationId } });
    expect(installation?.lastFailureMessage).toContain('must export an object with register(ctx)');
  });

  it('records contract output validation failures from the dispatcher', async () => {
    const slug = `invalid-output-${Date.now().toString(36)}`.slice(0, 30);
    const installationId = await createPlugin(slug, `
module.exports = { register(ctx) {
  ctx.contracts.implement('payment', 2, {
    describe: () => ({ displayName: '' }),
    createSession: () => ({ sessionId: 'session', action: { type: 'instructions', text: 'Pay' } }),
    queryByRequestKey: () => ({ status: 'pending' }),
  });
} };`, true, [{ name: 'payment', version: 2 }]);

    await expect(callContract(slug, 'payment', 2, 'describe', {})).rejects.toMatchObject({ code: 'CONTRACT_RESPONSE_INVALID' });
    const installation = await prisma.pluginInstallation.findUnique({ where: { id: installationId } });
    expect(installation?.lastFailureMessage).toContain('Invalid payment v2 describe response');
  });

  it('rejects declared-but-unimplemented and implemented-but-undeclared contracts', async () => {
    const declaredSlug = `declared-${Date.now().toString(36)}`.slice(0, 30);
    const undeclaredSlug = `undeclared-${Date.now().toString(36)}`.slice(0, 30);
    const declaredId = await createPlugin(declaredSlug, 'module.exports = { register() {} };', true, [{ name: 'payment', version: 2 }]);
    const undeclaredId = await createPlugin(undeclaredSlug, `
module.exports = { register(ctx) {
  ctx.contracts.implement('payment', 2, {
    describe: () => ({ displayName: 'Gateway', requiresManualConfirmation: false, unpaidTimeoutMinutes: 30, supportedCurrencies: ['USD'], account: { namespace: 'fixture', merchantAccount: 'fixture', environment: 'test' } }),
    createSession: () => ({ sessionId: 'session', action: { type: 'instructions', text: 'Pay' } }),
    queryByRequestKey: () => ({ status: 'pending' }),
  });
} };`);

    await loadEnabledPluginRuntimes();

    const [declared, undeclared] = await Promise.all([
      prisma.pluginInstallation.findUnique({ where: { id: declaredId } }),
      prisma.pluginInstallation.findUnique({ where: { id: undeclaredId } }),
    ]);
    expect(declared?.lastFailureMessage).toContain('declared but did not implement contract payment v2');
    expect(undeclared?.lastFailureMessage).toContain('implements undeclared contract payment v2');
  });

  it('requires every mandatory payment v2 method at load time', async () => {
    const slug = `missing-method-${Date.now().toString(36)}`.slice(0, 30);
    const installationId = await createPlugin(slug, `
module.exports = { register(ctx) {
  ctx.contracts.implement('payment', 2, { describe: () => ({}) });
} };`, true, [{ name: 'payment', version: 2 }]);

    await loadEnabledPluginRuntimes();

    expect((await prisma.pluginInstallation.findUnique({ where: { id: installationId } }))?.lastFailureMessage).toContain('Payment v2 contract requires createSession');
  });

  it('resolves the enabled tax provider and lists every enabled shipping provider', async () => {
    const fulfillmentSlug = `fulfill-provider-${Date.now().toString(36)}`.slice(0, 30);
    const taxSlug = `tax-provider-${Date.now().toString(36)}`.slice(0, 30);
    const shippingOneSlug = `ship-one-${Date.now().toString(36)}`.slice(0, 30);
    const shippingTwoSlug = `ship-two-${Date.now().toString(36)}`.slice(0, 30);
    const fulfillmentId = await createPlugin(fulfillmentSlug, 'module.exports = { register(ctx) { ctx.contracts.implement(\'fulfillment\', 1, { createFulfillment: () => ({ fulfillmentId: \'test\', status: \'pending\' }) }); } };', false, [{ name: 'fulfillment', version: 1 }]);
    await PluginManagementService.updateInstance(fulfillmentId, { enabled: true });
    await createPlugin(taxSlug, 'module.exports = { register() {} };', true, [{ name: 'tax', version: 1 }]);
    await createPlugin(shippingOneSlug, 'module.exports = { register() {} };', true, [{ name: 'shipping', version: 1 }]);
    await createPlugin(shippingTwoSlug, 'module.exports = { register() {} };', true, [{ name: 'shipping', version: 1 }]);

    expect((await resolveSingleProvider('fulfillment'))?.pluginSlug).toBe(fulfillmentSlug);
    const taxProviders = (await listProviders('tax')).map((provider) => provider.pluginSlug);
    expect(taxProviders).toContain(taxSlug);
    expect(taxProviders).toContain((await resolveSingleProvider('tax'))?.pluginSlug);
    expect((await listProviders('shipping')).map((provider) => provider.pluginSlug)).toEqual(expect.arrayContaining([shippingOneSlug, shippingTwoSlug]));
  });

  it('dispatches shipping quotes and rejects invalid shipping output', async () => {
    const validSlug = `shipping-valid-${Date.now().toString(36)}`.slice(0, 30);
    const invalidSlug = `shipping-invalid-${Date.now().toString(36)}`.slice(0, 30);
    await createPlugin(validSlug, "module.exports = { register(ctx) { ctx.contracts.implement('shipping', 1, { quote: () => ({ options: [{ id: 'standard', label: 'Standard', amountMinor: 499 }] }) }); } };", true, [{ name: 'shipping', version: 1 }]);
    await createPlugin(invalidSlug, "module.exports = { register(ctx) { ctx.contracts.implement('shipping', 1, { quote: () => ({ options: [{ id: 'broken', amountMinor: 0 }] }) }); } };", true, [{ name: 'shipping', version: 1 }]);

    await expect(callContract(validSlug, 'shipping', 1, 'quote', {})).resolves.toEqual({ options: [{ id: 'standard', label: 'Standard', amountMinor: 499 }] });
    await expect(callContract(invalidSlug, 'shipping', 1, 'quote', {})).rejects.toMatchObject({ code: 'CONTRACT_RESPONSE_INVALID' });
  });

  it('dispatches tax calculations and rejects inconsistent tax results', async () => {
    const validSlug = `tax-valid-${Date.now().toString(36)}`.slice(0, 30);
    const totalSlug = `tax-total-${Date.now().toString(36)}`.slice(0, 30);
    const lineSlug = `tax-line-${Date.now().toString(36)}`.slice(0, 30);
    const source = (result: string) => `module.exports = { register(ctx) { ctx.contracts.implement('tax', 1, { calculate: () => (${result}) }); } };`;
    await createPlugin(validSlug, source("{ pricesIncludeTax: false, lines: [{ lineId: 'line-1', taxMinor: 100 }], shippingTaxMinor: 20, totalTaxMinor: 120 }"), true, [{ name: 'tax', version: 1 }]);
    await createPlugin(totalSlug, source("{ pricesIncludeTax: false, lines: [{ lineId: 'line-1', taxMinor: 100 }], shippingTaxMinor: 20, totalTaxMinor: 119 }"), true, [{ name: 'tax', version: 1 }]);
    await createPlugin(lineSlug, source("{ pricesIncludeTax: false, lines: [], shippingTaxMinor: 20, totalTaxMinor: 20 }"), true, [{ name: 'tax', version: 1 }]);
    const input = {
      currency: 'USD', address: { country: 'US', region: 'CA' },
      lines: [{ lineId: 'line-1', productId: 'product', variantId: 'variant', quantity: 1, amountMinor: 1000 }],
      shippingAmountMinor: 200,
    };

    const breaker = vi.spyOn(sharedProtection, 'breaker');
    try {
      await expect(callContract(validSlug, 'tax', 1, 'calculate', {
        ...input, address: { country: '' },
      })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      await expect(callContract(validSlug, 'tax', 1, 'calculate', {
        ...input, shippingAmountMinor: 0.5,
      })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
      expect(breaker).not.toHaveBeenCalled();
    } finally {
      breaker.mockRestore();
    }
    await expect(callContract(validSlug, 'tax', 1, 'calculate', input)).resolves.toMatchObject({ totalTaxMinor: 120 });
    await expect(callContract(totalSlug, 'tax', 1, 'calculate', input)).rejects.toMatchObject({ code: 'CONTRACT_RESPONSE_INVALID' });
    await expect(callContract(lineSlug, 'tax', 1, 'calculate', input)).rejects.toMatchObject({ code: 'CONTRACT_RESPONSE_INVALID' });
  });

  it('dispatches fulfillment and notification contracts', async () => {
    const fulfillmentSlug = `fulfillment-${Date.now().toString(36)}`.slice(0, 30);
    const notificationSlug = `notification-${Date.now().toString(36)}`.slice(0, 30);
    await createPlugin(fulfillmentSlug, "module.exports = { register(ctx) { ctx.contracts.implement('fulfillment', 1, { createFulfillment: () => ({ fulfillmentId: 'fulfillment-1', status: 'pending' }) }); } };", true, [{ name: 'fulfillment', version: 1 }]);
    await createPlugin(notificationSlug, "module.exports = { register(ctx) { ctx.contracts.implement('notification', 3, { verifyReceipt: () => ({ outcome: 'unavailable', code: 'RECEIPTS_UNAVAILABLE' }), send: () => ({ outcome: 'accepted', providerMessageId: 'message-1' }) }); } };", true, [{ name: 'notification', version: 3 }]);

    await expect(callContract(fulfillmentSlug, 'fulfillment', 1, 'createFulfillment', {})).resolves.toMatchObject({ fulfillmentId: 'fulfillment-1' });
    await expect(callContract(notificationSlug, 'notification', 3, 'send', {})).resolves.toEqual({ outcome: 'accepted', providerMessageId: 'message-1' });
  });

  it('replaces the enabled tax provider through its disable lifecycle path', async () => {
    const firstSlug = `tax-first-${Date.now().toString(36)}`.slice(0, 30);
    const secondSlug = `tax-second-${Date.now().toString(36)}`.slice(0, 30);
    const marker = path.join(os.tmpdir(), `.tax-disabled-${firstSlug}`); markerPaths.push(marker);
    const source = (includeHook: boolean) => `const fs = require('fs'); module.exports = { ${includeHook ? `__lifecycle_onDisable: () => fs.writeFileSync(${JSON.stringify(marker)}, 'disabled'),` : ''} register(ctx) { ctx.contracts.implement('tax', 1, { calculate: () => ({ pricesIncludeTax: false, lines: [], shippingTaxMinor: 0, totalTaxMinor: 0 }) }); } };`;
    const firstId = await createPlugin(firstSlug, source(true), true, [{ name: 'tax', version: 1 }], { onDisable: true });
    const secondId = await createPlugin(secondSlug, source(false), false, [{ name: 'tax', version: 1 }]);

    const updated = await PluginManagementService.updateInstance(secondId, { enabled: true });
    expect(updated.replacedPlugins).toContain(firstSlug);
    expect((await prisma.pluginInstallation.findUnique({ where: { id: firstId } }))?.enabled).toBe(false);
    expect(await fs.readFile(marker, 'utf8')).toBe('disabled');
  });

  it('replaces the enabled notification provider through its disable lifecycle path', async () => {
    const firstSlug = `notify-first-${Date.now().toString(36)}`.slice(0, 30);
    const secondSlug = `notify-second-${Date.now().toString(36)}`.slice(0, 30);
    const marker = path.join(os.tmpdir(), `.notification-disabled-${firstSlug}`); markerPaths.push(marker);
    const source = (includeHook: boolean) => `const fs = require('fs'); module.exports = { ${includeHook ? `__lifecycle_onDisable: () => fs.writeFileSync(${JSON.stringify(marker)}, 'disabled'),` : ''} register(ctx) { ctx.contracts.implement('notification', 3, { verifyReceipt: () => ({ outcome: 'unavailable', code: 'RECEIPTS_UNAVAILABLE' }), send: () => ({ outcome: 'accepted' }) }); } };`;
    const firstId = await createPlugin(firstSlug, source(true), true, [{ name: 'notification', version: 3 }], { onDisable: true });
    const secondId = await createPlugin(secondSlug, source(false), false, [{ name: 'notification', version: 3 }]);

    const updated = await PluginManagementService.updateInstance(secondId, { enabled: true });
    expect(updated.replacedPlugins).toContain(firstSlug);
    expect((await prisma.pluginInstallation.findUnique({ where: { id: firstId } }))?.enabled).toBe(false);
    expect(await fs.readFile(marker, 'utf8')).toBe('disabled');
  });

  it('increments the registry version for restore and purge', async () => {
    const slug = `registry-${Date.now().toString(36)}`.slice(0, 30);
    await createPlugin(slug, 'module.exports = { register() {} };');
    const before = (await prisma.systemSettings.findUnique({ where: { id: 'system' } }))?.pluginRegistryVersion ?? 0;

    await PluginManagementService.uninstallPlugin(slug);
    await PluginManagementService.restorePlugin(slug);
    const afterRestore = (await prisma.systemSettings.findUnique({ where: { id: 'system' } }))?.pluginRegistryVersion ?? 0;
    expect(afterRestore).toBe(before + 2);

    await PluginManagementService.uninstallPlugin(slug);
    await PluginManagementService.purgePlugin(slug, slug);
    const afterPurge = (await prisma.systemSettings.findUnique({ where: { id: 'system' } }))?.pluginRegistryVersion ?? 0;
    expect(afterPurge).toBe(afterRestore + 2);
  });

  it('records an unknown stored manifest field while loading healthy plugins', async () => {
    const goodSlug = `startup-good-${Date.now().toString(36)}`.slice(0, 30);
    const badSlug = `startup-bad-${Date.now().toString(36)}`.slice(0, 30);
    const goodId = await createPlugin(goodSlug, `
module.exports = {
  register(ctx) { ctx.events.subscribe('order.created', 1, () => undefined); },
};`);
    await createPlugin(badSlug, 'module.exports = { register() {} };');
    const installed = await prisma.pluginInstall.findUniqueOrThrow({ where: { slug: badSlug } });
    await prisma.pluginInstall.update({
      where: { slug: badSlug },
      data: { manifestJson: { ...(installed.manifestJson as Record<string, unknown>), storefrontScript: '/inject.js' } },
    });

    await loadEnabledPluginRuntimes();

    expect(hasEventHandler(goodId, 'order.created', 1)).toBe(true);
    const failed = await prisma.pluginInstallation.findUnique({
      where: { pluginSlug_instanceKey: { pluginSlug: badSlug, instanceKey: 'default' } },
    });
    expect(failed?.lastFailureAt).not.toBeNull();
    expect(failed?.lastFailureMessage).toContain('Stored manifest');
    expect(failed?.lastFailureMessage).toContain('storefrontScript');
  });

  it('refuses a package manifest whose version differs from the installed record', async () => {
    const slug = `manifest-version-${Date.now().toString(36)}`.slice(0, 30);
    const installationId = await createPlugin(slug, 'module.exports = { register() {} };');
    await prisma.pluginInstall.update({ where: { slug }, data: { version: '2.0.0' } });

    await loadEnabledPluginRuntimes();

    const installation = await prisma.pluginInstallation.findUnique({ where: { id: installationId } });
    expect(installation?.lastFailureAt).not.toBeNull();
    expect(installation?.lastFailureMessage).toContain('must match the installed slug and version');
  });

  it('continues event dispatch after a handler failure and refreshes after an external registry change', async () => {
    const failingSlug = `event-fail-${Date.now().toString(36)}`.slice(0, 30);
    const healthySlug = `event-good-${Date.now().toString(36)}`.slice(0, 30);
    const marker = path.join(os.tmpdir(), `.plugin-event-${healthySlug}.txt`);
    markerPaths.push(marker);
    const failingId = await createPlugin(failingSlug, `
module.exports = {
  register(ctx) { ctx.events.subscribe('order.created', 1, () => { throw new Error('handler failed'); }); },
};`);
    const healthyId = await createPlugin(healthySlug, `
const fs = require('fs');
module.exports = {
  register(ctx) { ctx.events.subscribe('order.created', 1, () => fs.appendFileSync(${JSON.stringify(marker)}, 'handled\\n')); },
};`);

    const emit = async () => {
      const event = await prisma.$transaction((tx) => emitEvent(tx, 'order.created', 1, 'test', { id: 'test', userId: 'test', totalAmount: 1, currency: 'USD', items: [] }));
      eventIds.push(event.id);
      await prisma.$executeRaw`UPDATE public.event_deliveries
        SET "nextAttemptAt" = statement_timestamp() - interval '1 second'
        WHERE "eventId" = ${event.id} AND "installationId" IN (${failingId}, ${healthyId}) AND status = 'PENDING' AND attempts = 0`;
      return event;
    };
    const firstEvent = await emit();
    const engine = createWorkerEventDelivery('lifecycle-test');
    await engine.runOnce();
    await engine.drain();
    expect(await fs.readFile(marker, 'utf-8')).toBe('handled\n');
    expect((await prisma.eventDelivery.findUniqueOrThrow({ where: { eventId_installationId: { eventId: firstEvent.id, installationId: failingId } } })).lastError).toContain('handler failed');

    await prisma.pluginInstallation.update({ where: { id: healthyId }, data: { enabled: false } });
    await prisma.systemSettings.upsert({
      where: { id: 'system' },
      create: { id: 'system', pluginRegistryVersion: 1 },
      update: { pluginRegistryVersion: { increment: 1 } },
    });
    const secondEvent = await emit();
    await engine.runOnce();
    await engine.drain();
    expect((await prisma.eventDelivery.findUniqueOrThrow({ where: { eventId_installationId: { eventId: secondEvent.id, installationId: failingId } } })).lastError).toContain('handler failed');
    expect(await fs.readFile(marker, 'utf-8')).toBe('handled\n');
  });
});
