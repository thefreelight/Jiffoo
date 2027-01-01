import { createHash } from 'node:crypto';
import fastify from 'fastify';
import { exportJWK, generateKeyPair, SignJWT, type KeyLike } from 'jose';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerAdminOidcRoutes } from '@/core/auth/admin-oidc-routes';

const mocks = vi.hoisted(() => ({
  redis: new Map<string, string>(), keys: [] as object[], login: vi.fn(), exchange: vi.fn(),
}));
vi.mock('@/core/auth/service', () => ({ AuthService: { loginMappedAdmin: mocks.login } }));
vi.mock('@/core/cache/service', () => ({ CacheService: { getRedisClient: () => ({
  set: (key: string, value: string, ex: string, seconds: number, nx: string) => {
    expect([ex, seconds, nx]).toEqual(['EX', 300, 'NX']);
    mocks.redis.set(key, value);
    return 'OK';
  },
  getdel: (key: string) => {
    const value = mocks.redis.get(key);
    mocks.redis.delete(key);
    return value;
  },
}) } }));
vi.mock('jose', async importOriginal => {
  const jose = await importOriginal<typeof import('jose')>();
  return {
    ...jose,
    createRemoteJWKSet: (url: URL) => {
      expect(url.href).toBe('https://id.example.test/jwks');
      return jose.createLocalJWKSet({ keys: mocks.keys });
    },
  };
});

const issuer = 'https://id.example.test';
const config = {
  issuer, authorizationEndpoint: issuer + '/authorize', tokenEndpoint: issuer + '/token', jwksUri: issuer + '/jwks',
  redirectUri: 'https://admin.example.test/en/auth/login', clientId: 'admin', clientSecret: 'example',
  mappings: [{ issuer, subject: 'sub-1', adminId: 'local-1' }],
};

describe('Admin OIDC', () => {
  const app = fastify();
  let signingKey: KeyLike;
  beforeAll(async () => {
    const keys = await generateKeyPair('RS256');
    signingKey = keys.privateKey;
    mocks.keys.push(await exportJWK(keys.publicKey));
    registerAdminOidcRoutes(app);
  });
  beforeEach(() => {
    mocks.redis.clear();
    mocks.exchange.mockReset();
    mocks.login.mockReset();
    vi.stubEnv('ADMIN_URL', 'https://admin.example.test');
    vi.stubEnv('ADMIN_OIDC_CONFIG', JSON.stringify(config));
    vi.stubGlobal('fetch', mocks.exchange);
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  afterAll(async () => { await app.close(); });

  const start = () => app.inject({ method: 'POST', url: '/oidc/start', payload: {} });
  const finish = (payload: object) => app.inject({ method: 'POST', url: '/oidc/callback', payload });
  async function transaction(overrides: object = {}, key = signingKey) {
    const response = await start();
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    const { authorizationUrl, binding } = response.json().data;
    const url = new URL(authorizationUrl), query = url.searchParams;
    expect(url.origin + url.pathname).toBe(config.authorizationEndpoint);
    expect(query.get('redirect_uri')).toBe(config.redirectUri);
    expect(query.get('code_challenge_method')).toBe('S256');
    expect(authorizationUrl).not.toContain(binding);
    const now = Math.floor(Date.now() / 1000);
    const idToken = await new SignJWT({
      iss: issuer, aud: config.clientId, sub: 'sub-1', nonce: query.get('nonce'), iat: now, exp: now + 60,
      email: 'local@example.test', role: 'ADMIN', ...overrides,
    }).setProtectedHeader({ alg: 'RS256' }).sign(key);
    mocks.exchange.mockResolvedValue(new Response(JSON.stringify({ id_token: idToken })));
    return { payload: { code: 'code', binding, state: query.get('state') }, query };
  }

  it('keeps local-only mode on absent, ambiguous or unsafe settings', async () => {
    for (const value of ['', '{', JSON.stringify({ ...config, mappings: [...config.mappings, ...config.mappings] }),
      JSON.stringify({ ...config, redirectUri: 'https://other.example.test/en/auth/login' }),
      JSON.stringify({ ...config, redirectUri: 'http://admin.example.test/en/auth/login' })]) {
      vi.stubEnv('ADMIN_OIDC_CONFIG', value);
      expect((await app.inject('/oidc')).json().data).toEqual({ enabled: false });
      expect((await start()).statusCode).toBe(403);
    }
    expect(mocks.redis.size).toBe(0);
  });

  it('redeems the matching browser transaction once, using PKCE and a confidential client', async () => {
    mocks.login.mockResolvedValue({
      user: { id: 'local-1', username: 'admin', role: 'ADMIN', email: 'local@example.test', emailVerified: true },
      access_token: 'local-token', refresh_token: 'local-refresh', token_type: 'Bearer', expires_in: 100, token: 'local-token',
    });
    const { payload, query } = await transaction();
    expect((await finish({ ...payload, binding: 'x'.repeat(43) })).statusCode).toBe(403);
    expect(mocks.exchange).not.toHaveBeenCalled();
    const result = await finish({ ...payload, iss: issuer });
    expect(result.statusCode).toBe(200);
    expect(result.json().data.access_token).toBe('local-token');
    expect(mocks.login).toHaveBeenCalledWith('local-1');
    const [endpoint, options] = mocks.exchange.mock.calls[0];
    expect(endpoint).toBe(config.tokenEndpoint);
    expect(options.redirect).toBe('error');
    expect(options.headers.Authorization).toBe('Basic ' + Buffer.from('admin:example').toString('base64'));
    expect(options.body.get('redirect_uri')).toBe(config.redirectUri);
    expect(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url')).toBe(query.get('code_challenge'));
    expect((await finish(payload)).statusCode).toBe(403);
    expect(mocks.exchange).toHaveBeenCalledTimes(1);
  });

  it.each([{ sub: 'SUB-1' }, { nonce: 'wrong' }, { iss: issuer + '/' }, { aud: 'other' },
    { azp: 'other' }, { exp: 1 }, { iat: 1 }, { aud: ['admin', 'other'] }])('rejects unexpected claims %j', async claims => {
    const { payload } = await transaction(claims);
    expect((await finish(payload)).statusCode).toBe(403);
    expect(mocks.login).not.toHaveBeenCalled();
  });

  it('rejects an untrusted signature or response issuer', async () => {
    const foreign = await generateKeyPair('RS256');
    const { payload } = await transaction({}, foreign.privateKey);
    expect((await finish(payload)).statusCode).toBe(403);
    const second = await transaction();
    expect((await finish({ ...second.payload, iss: issuer + '/' })).statusCode).toBe(403);
    expect(mocks.exchange).toHaveBeenCalledTimes(1);
    expect(mocks.login).not.toHaveBeenCalled();
  });
});
