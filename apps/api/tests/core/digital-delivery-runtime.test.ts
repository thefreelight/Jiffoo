import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { DigitalDeliveryV1Input } from '@jiffoo/shared';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@/config/database', () => ({ prisma: {} }));
vi.mock('@/infra/shared-protection', () => ({ SharedProtectionUnavailable: class extends Error {} }));
vi.mock('@/core/plugin-storage/service', () => ({ createStorageApi: () => ({}) }));
vi.mock('@/core/plugins/tasks', () => ({ createTaskApi: () => ({}), withInstallationTaskHandler: (_id: unknown, _generation: unknown, _hash: unknown, run: () => unknown) => run() }));
vi.mock('@/core/extensions/host-capabilities/service', () => ({}));
vi.mock('@/core/extensions/shared/config-crypto', () => ({ redactPluginText: (value: string) => value }));
vi.mock('@/core/extensions/runtime/plugin-module-loader', () => ({ assertNoLegacyPluginMigrations: () => {} }));
vi.mock('@/core/extensions/runtime/plugin-database', () => ({
  createPluginDatabase: () => ({}), withPluginDatabaseHandler: (_slug: unknown, _id: unknown, run: () => unknown) => run(),
}));
vi.mock('@/core/extensions/runtime/gateway-protection', () => ({ PLUGIN_REGISTER_TIMEOUT_MS: 100, getPluginTimeoutMs: () => 100 }));
vi.mock('@/core/extensions/runtime/service-runtime', () => ({ serviceCoreError: (code: string) => ({ code }) }));

import { registerContractV1Runtime } from '@/core/extensions/runtime/contract-v1-runtime';
import { reserveDigitalDelivery, withDigitalDeliveryInvocation } from '@/core/extensions/runtime/digital-delivery-scope';

const generation = 2n;
const marker = 'fixture-private-material';
const installation = 'chosen-installation';
const url = '/__contracts/digitalDelivery/v1/release';
const grant = (expiresAt = new Date(Date.now() + 30_000)): DigitalDeliveryV1Input<'release'> => ({
  authorization: { orderId: 'order', unitId: 'unit', installationId: installation, capability: 'release',
    requestId: randomUUID(), expiresAt: expiresAt.toISOString(), subject: { kind: 'GUEST' }, ownershipRevision: '[null,null]', claimedAt: null },
  payload: { challenge: 'fixture-challenge' },
});

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map(app => app.close()));
  vi.restoreAllMocks();
});

async function runtime(slug: string, installationId: string, runtimeGeneration = generation, failure = false) {
  const app = Fastify({ logger: false });
  apps.push(app);
  const handler = vi.fn((value: unknown) => ({ payload: { secret: marker, value } }));
  const delegated = vi.fn();
  await registerContractV1Runtime(app, { register(ctx) {
    ctx.contracts.implement('digitalDelivery', 1, { prepare: handler, release: async input => {
      ctx.logger.info(marker, input);
      ctx.logger.warn(marker);
      ctx.logger.error(marker);
      expect(await ctx.services.call({} as never)).toEqual({ code: 'PLUGIN_SERVICE_PERMISSION_DENIED' });
      if (failure) throw new Error(marker);
      return handler(input);
    } });
  } }, { slug, installationId, generation: runtimeGeneration, zipHash: 'fixture', version: '1.0.0', config: {},
    declaredContracts: [{ name: 'digitalDelivery', version: 1 }], subscriptions: [], callService: delegated });
  return { app, handler, delegated };
}

it('gives only the matching internal handler one invocation with a frozen grant', async () => {
  const { app, handler, delegated } = await runtime('chosen', installation);
  const input = grant();
  const admission = reserveDigitalDelivery(input, generation);
  const raw = await app.inject({ method: 'POST', url, payload: input });
  expect(raw.statusCode).toBe(404);
  expect(handler).not.toHaveBeenCalled();
  await withDigitalDeliveryInvocation(admission, async () => {
    const wrongCapability = await app.inject({ method: 'POST', url: url.replace('release', 'prepare') });
    expect(wrongCapability.statusCode).toBe(404);
    const valid = await app.inject({ method: 'POST', url });
    expect(valid.statusCode).toBe(200);
    expect(valid.json().payload.secret).toBe(marker);
    expect((await app.inject({ method: 'POST', url })).statusCode).toBe(404);
  });
  expect(handler).toHaveBeenCalledTimes(1);
  expect(delegated).not.toHaveBeenCalled();
  expect(handler.mock.calls[0][0]).toEqual(input);
  expect(Object.isFrozen((handler.mock.calls[0][0] as typeof input).authorization)).toBe(true);
  expect(() => reserveDigitalDelivery(input, generation)).toThrow('admission rejected');
});

it('does not admit another plugin, another installation, or a stale installation generation', async () => {
  for (const [slug, id, revision] of [['other-plugin', 'foreign-id', 2n], ['chosen', 'other-installation', 2n], ['chosen', installation, 3n]] as const) {
    const { app, handler } = await runtime(slug, id, revision);
    const result = await withDigitalDeliveryInvocation(reserveDigitalDelivery(grant(), generation), async () => app.inject({ method: 'POST', url }));
    expect(result.statusCode).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  }
});

it('rejects expiry before reservation, after reservation and outside the live invocation', async () => {
  const { app, handler } = await runtime('chosen', installation);
  const now = Date.now();
  expect(() => reserveDigitalDelivery(grant(new Date(now - 1)), generation)).toThrow('admission rejected');
  const pending = reserveDigitalDelivery(grant(new Date(now + 10_000)), generation);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 11_000);
  const expired = await withDigitalDeliveryInvocation(pending, async () => app.inject({ method: 'POST', url }));
  expect(expired.statusCode).toBe(404);
  clock.mockRestore();
  expect((await app.inject({ method: 'POST', url })).statusCode).toBe(404);
  expect(handler).not.toHaveBeenCalled();
});

it('does not register a provider with an unsupported digital delivery version', async () => {
  const app = Fastify({ logger: false });
  apps.push(app);
  await expect(registerContractV1Runtime(app, { register(ctx) {
    ctx.contracts.implement('digitalDelivery', 2, { prepare: vi.fn(), release: vi.fn() });
  } }, { slug: 'incompatible', installationId: installation, generation, zipHash: 'fixture', version: '1.0.0',
    config: {}, declaredContracts: [{ name: 'digitalDelivery', version: 2 }], subscriptions: [] }))
    .rejects.toThrow('Unsupported contract digitalDelivery v2');
});

it('suppresses protected SDK logs and keeps internal failures free of material', async () => {
  const logs = ['info', 'warn', 'error'].map(level => vi.spyOn(console, level as 'info' | 'warn' | 'error').mockImplementation(() => {}));
  const { app } = await runtime('chosen', installation, generation, true);
  const result = await withDigitalDeliveryInvocation(reserveDigitalDelivery(grant(), generation), async () => app.inject({ method: 'POST', url }));
  expect(result.statusCode).toBe(502);
  expect(result.body).not.toContain(marker);
  logs.forEach(log => expect(log).not.toHaveBeenCalled());
});
