import { createHash } from 'node:crypto';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/utils/api-errors';
vi.mock('@/plugins/rate-limiter', () => ({ isProtectionExempt: () => false }));

const mocks = vi.hoisted(() => ({
  db: { $transaction: vi.fn() }, call: vi.fn(), account: vi.fn(), rate: vi.fn(),
  readExecution: vi.fn(), readInstallation: vi.fn(),
}));
vi.mock('@/config/database', () => ({ prisma: mocks.db }));
vi.mock('@/config/env', () => ({ env: { STOREFRONT_URL: 'https://shop.example' } }));
vi.mock('@/core/auth/middleware', () => ({ verifiedRequestSession: mocks.account }));
vi.mock('@/core/notifications/service', () => ({}));
vi.mock('@/core/settings/service', () => ({}));
vi.mock('@/infra/shared-protection', () => ({ sharedProtection: { rate: mocks.rate }, SharedProtectionUnavailable: class extends Error {} }));
vi.mock('@/core/extensions/runtime/plugin-runtime', () => ({ callDigitalDelivery: mocks.call }));
vi.mock('@/core/extensions/registry', () => ({ lockDigitalDeliveryInstallation: mocks.readInstallation }));
vi.mock('@/core/order/fulfillment', () => ({ readDigitalDeliveryExecution: mocks.readExecution }));

import { digitalDeliveryRoutes } from '@/core/guest/digital-delivery-routes';
import { declareErrorSchemas } from '@/utils/error-schemas';
import { guestOrderAccessDigest, requireGuestOrderAccess } from '@/core/guest/service';

const digest = (value: string) => createHash('sha256').update(value).digest();
const correct = 'a'.repeat(43);
const privateValue = 'protected-delivery-fixture';
const orderId = 'order-a';
const unitId = 'unit-a';
const origin = 'https://shop.example';
const url = `/orders/${orderId}/fulfillment-units/${unitId}/digital-delivery/release`;
const cookie = `jiffoo_guest_order_access=${correct}`;
const sessionCookie = `jiffoo_guest_checkout=${correct}`;

describe('order-scoped digital delivery HTTP boundary without services', () => {
  const app = Fastify({ logger: false });
  declareErrorSchemas(app);
  const expires = new Date();
  let owner: string | null;
  let claimedAt: Date | null;
  let revoked: boolean;
  let sessionRevoked: boolean;
  let version: number;
  let activeTransactions: number;
  let orderLocks: number;
  const response = { payload: { token: privateValue } };
  const guest = { id: 'guest-principal', guestPrincipalId: 'guest-principal', customerEmail: 'buyer@example.test' };
  const execution = { id: 'execution-a', installationId: 'installation-a', unitRevision: 1 };
  const installation = { id: execution.installationId, pluginSlug: 'provider-a', protectionGeneration: 3n, zipHash: 'package-a' };
  const run = (headers: Record<string, string> = { cookie }, path = url, payload: unknown = { payload: { challenge: 'opaque-plugin-challenge' } }) =>
    app.inject({ method: 'POST', url: path, headers: { origin, ...headers }, payload: payload as Record<string, unknown> });

  app.addHook('onRequest', async request => {
    const session = mocks.account();
    if (session) request.user = { id: session.userId } as typeof request.user;
  });
  void app.register(digitalDeliveryRoutes);
  afterAll(() => app.close());
  afterEach(() => vi.restoreAllMocks());

  beforeEach(() => {
    vi.resetAllMocks();
    owner = null; claimedAt = null; revoked = false; sessionRevoked = false;
    version = 7; activeTransactions = 0; orderLocks = 0;
    expires.setTime(Date.now() + 60_000);
    const tx = {
      $queryRaw: async ([query]: TemplateStringsArray) => {
        if (query.includes('public.orders')) orderLocks++;
        if (query.includes('guest_order_credentials')) return revoked ? [] : [{ expiresAt: expires }];
        if (query.includes('checkout_guest_principals')) return sessionRevoked ? [] : [{ expiresAt: expires }];
        return [{ id: owner }];
      },
      order: { findFirst: async ({ where }: { where: { id: string; userId?: null } }) =>
        where.id !== orderId || (where.userId === null && owner !== null) ? null : { ...guest, id: orderId, userId: owner, claimedAt } },
      user: { findUnique: async () => ({ sessionVersion: version }) },
      guestOrderCredential: { findFirst: async ({ where }: { where: { digest: Buffer; purpose: string } }) =>
        !revoked && where.purpose === 'ACCESS' && expires > new Date() && where.digest.equals(digest(correct)) ? { id: 'proof-a', expiresAt: expires } : null },
      checkoutGuestPrincipal: { findFirst: async ({ where }: { where: { sessionDigest: Buffer } }) =>
        !sessionRevoked && expires > new Date() && where.sessionDigest.equals(digest(correct)) ? { id: 'session-a', expiresAt: expires } : null },
    };
    mocks.db.$transaction.mockImplementation(async callback => {
      activeTransactions++;
      try { return await callback(tx); } finally { activeTransactions--; }
    });
    mocks.rate.mockResolvedValue({ allowed: true });
    mocks.readExecution.mockImplementation(async (_tx, order, unit) => {
      if (order !== orderId || unit !== unitId) throw new ApiError('NOT_FOUND');
      return execution;
    });
    mocks.readInstallation.mockImplementation(async (_tx, id) => id === installation.id ? installation : null);
    mocks.call.mockImplementation(async () => {
      expect(activeTransactions).toBe(0);
      return response;
    });
  });

  it.each([
    ['recovery cookie', { cookie }],
    ['checkout session', { cookie: sessionCookie }],
    ['explicit access header', { 'x-checkout-guest-access': correct }],
  ] as const)('admits a valid guest %s and exposes only the selected private result', async (_label, headers) => {
    const result = await run(headers);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toEqual({ success: true, data: response.payload });
    expect(result.headers).toMatchObject({ 'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
    expect(result.headers.etag).toBeUndefined();
    expect(orderLocks).toBe(2);
    const [slug, provider, input] = mocks.call.mock.calls[0];
    expect(slug).toBe(installation.pluginSlug);
    expect(provider).toEqual({ generation: 3n, zipHash: 'package-a' });
    expect(input.authorization).toMatchObject({ orderId, unitId, installationId: installation.id, capability: 'release', subject: { kind: 'GUEST' }, claimedAt: null });
    expect(JSON.stringify(input)).not.toMatch(new RegExp(`${correct}|guest-principal|proof-a|session-a|buyer@example.test`));
  });

  it.each([
    ['anonymous', {}, url, 401],
    ['other guest', { cookie: 'jiffoo_guest_order_access=' + 'b'.repeat(43) }, url, 404],
    ['different origin', { cookie, origin: 'https://other.example' }, url, 403],
    ['invalid account token with guest cookie', { cookie, authorization: 'Bearer invalid' }, url, 401],
    ['different order', { cookie }, url.replace(orderId, 'order-b'), 404],
    ['different unit', { cookie }, url.replace(unitId, 'unit-b'), 404],
    ['client installation selector', { cookie }, url + '?installationId=another', 400],
  ] as const)('refuses %s', async (_label, headers, path, status) => {
    const result = await run(headers, path);
    expect(result.statusCode).toBe(status);
    expect(result.json()).toMatchObject({ success: false, error: { code: expect.any(String), message: expect.any(String) } });
    expect(result.headers['cache-control']).toBe('private, no-store');
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it('returns a typed authentication refusal without identity or Origin', async () => {
    const result = await app.inject({ method: 'POST', url, payload: { payload: {} } });
    expect(result.statusCode).toBe(401);
    expect(result.json()).toMatchObject({ success: false, error: { code: 'UNAUTHORIZED', message: expect.any(String) } });
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it('does not accept provider, capability, or subject overrides in the outer envelope', async () => {
    const result = await run({ cookie }, url, { payload: {}, installationId: 'another', customerId: 'another' });
    expect(result.statusCode).toBe(400);
    expect(mocks.call).not.toHaveBeenCalled();
  });

  it('authenticates only the owner, including after claim', async () => {
    owner = 'buyer';
    const headers = { authorization: 'Bearer core-account-token' };
    mocks.account.mockReturnValue({ userId: 'other', sessionVersion: version, expiresAt: expires.getTime() });
    expect((await run(headers)).statusCode).toBe(404);
    mocks.account.mockReturnValue({ userId: owner, sessionVersion: version, expiresAt: expires.getTime() });
    expect((await run(headers)).statusCode).toBe(200);
    const original = mocks.call.mock.calls.at(-1)![2].authorization;
    claimedAt = new Date();
    expect((await run({ cookie })).statusCode).toBe(404);
    expect((await run(headers)).statusCode).toBe(200);
    const claimed = mocks.call.mock.calls.at(-1)![2].authorization;
    expect(claimed).toMatchObject({ subject: { kind: 'ACCOUNT', customerId: owner }, claimedAt: claimedAt.toISOString() });
    expect(claimed.ownershipRevision).not.toBe(original.ownershipRevision);
    expect(JSON.stringify(claimed)).not.toContain('core-account-token');
  });

  it('does not release when claim completes during plugin work', async () => {
    mocks.call.mockImplementationOnce(async () => {
      expect(activeTransactions).toBe(0);
      owner = 'buyer'; claimedAt = new Date(); revoked = true;
      return response;
    });
    const result = await run();
    expect(result.statusCode).toBe(404);
    expect(result.body).not.toContain(privateValue);
    expect(orderLocks).toBe(2);
  });

  it.each(['before', 'during'])('denies expired or revoked guest access %s provider work', async phase => {
    for (const change of [() => expires.setTime(Date.now() - 1), () => { revoked = true; }]) {
      expires.setTime(Date.now() + 60_000); revoked = false;
      if (phase === 'before') change();
      else mocks.call.mockImplementationOnce(async () => { change(); return response; });
      const result = await run();
      expect(result.statusCode).toBe(404);
      expect(result.body).not.toContain(privateValue);
    }
    expect(mocks.call).toHaveBeenCalledTimes(phase === 'before' ? 0 : 2);
  });

  it('does not switch proofs if the admitted proof is revoked during plugin work', async () => {
    mocks.call.mockImplementationOnce(async () => { revoked = true; return response; });
    expect((await run({ cookie: `${cookie}; ${sessionCookie}` })).statusCode).toBe(404);
    expect((await run({ cookie: sessionCookie })).statusCode).toBe(200);
  });

  it('rejects an installation disabled during delivery and a stale generation', async () => {
    mocks.readInstallation.mockResolvedValueOnce(null);
    expect((await run()).statusCode).toBe(404);
    for (const current of [null, { ...installation, protectionGeneration: 4n }, { ...installation, id: 'other-installation' }]) {
      mocks.readInstallation.mockResolvedValueOnce(installation).mockResolvedValueOnce(current);
      expect((await run()).statusCode).toBe(404);
    }
  });

  it('rejects an account session revoked during plugin work', async () => {
    owner = 'buyer';
    mocks.account.mockReturnValue({ userId: owner, sessionVersion: version, expiresAt: expires.getTime() });
    mocks.call.mockImplementationOnce(async () => { version++; return response; });
    expect((await run({ authorization: 'Bearer account' })).statusCode).toBe(401);
  });

  it('drops provider diagnostics and protects parsing errors', async () => {
    mocks.call.mockRejectedValueOnce(new Error(privateValue));
    const failure = await run();
    expect(failure.statusCode).toBe(503);
    expect(failure.body).not.toContain(privateValue);
    const malformed = await app.inject({ method: 'POST', url, headers: { origin, 'content-type': 'application/json' }, payload: '{"bad":' });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.headers['cache-control']).toBe('private, no-store');
  });

  it('preserves the existing guest order accessor and its projection', async () => {
    const proof = guestOrderAccessDigest({ method: 'GET', headers: { cookie } } as never)!;
    const result = await mocks.db.$transaction((tx: never) => requireGuestOrderAccess(tx, orderId, proof));
    expect(result).toMatchObject({ id: orderId, guestPrincipalId: 'guest-principal' });
    expect(result).not.toHaveProperty('proof');
  });
});
