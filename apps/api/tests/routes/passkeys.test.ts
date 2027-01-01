import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { CacheService } from '@/core/cache/service';
import { createTestApp } from '../helpers/create-test-app';
import { createTestUser, signJwt } from '../helpers/auth';
import { getTestPrisma } from '../helpers/db';

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest();
const encode = (data: Uint8Array) => Buffer.from(data).toString('base64url');

// WebAuthn none attestation and ES256 assertions signed by an ephemeral test
// authenticator. Keep the actual verification library and database in the path.
function authenticator(origin: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const cose = isoCBOR.encode(new Map<number, number | Uint8Array>([
    [1, 2], [3, -7], [-1, 1], [-2, new Uint8Array(Buffer.from(x!, 'base64url'))], [-3, new Uint8Array(Buffer.from(y!, 'base64url'))],
  ]));
  const rp = sha(new URL(origin).hostname);
  const cid = randomBytes(32);
  const base = { id: encode(cid), rawId: encode(cid), type: 'public-key', clientExtensionResults: {} };
  return {
    register(challenge: string) {
      const authData = Buffer.concat([rp, Buffer.from([0x45, 0, 0, 0, 0]), Buffer.alloc(16), Buffer.from([0, cid.length]), cid, cose]);
      const attestation = isoCBOR.encode(new Map<string, string | Uint8Array | Map<never, never>>([
        ['fmt', 'none'], ['attStmt', new Map<never, never>()], ['authData', new Uint8Array(authData)],
      ]));
      return { ...base, response: {
        clientDataJSON: encode(Buffer.from(JSON.stringify({ type: 'webauthn.create', challenge, origin }))),
        attestationObject: encode(attestation),
      } };
    },
    assert(challenge: string, userHandle: string, flags = 5, location = origin, counter = 0) {
      const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: location }));
      const authData = Buffer.concat([rp, Buffer.from([flags, 0, 0, 0, counter])]);
      return { ...base, response: {
        clientDataJSON: encode(client), userHandle, authenticatorData: encode(authData),
        signature: encode(sign('sha256', Buffer.concat([authData, sha(client)]), privateKey)),
      } };
    },
  };
}

describe('Passkeys on separate Admin and Shop origins', () => {
  const db = getTestPrisma(), userIds: string[] = [];
  const redis = new Map<string, string>();
  const origins = { admin: 'https://admin.example.test', shop: 'https://shop.example.test' };
  let app: FastifyInstance;
  beforeAll(async () => {
    vi.stubEnv('ADMIN_URL', origins.admin);
    vi.stubEnv('STOREFRONT_URL', origins.shop);
    vi.spyOn(CacheService, 'getRedisClient').mockReturnValue({
      set(k: string, value: string, unit: string, ttl: number, noOverwrite: string) {
        if (unit !== 'PX' || ttl !== 120000 || noOverwrite !== 'NX' || redis.has(k)) return null;
        redis.set(k, value);
        return 'OK';
      },
      getdel(k: string) {
        const result = redis.get(k);
        redis.delete(k);
        return result;
      },
    } as unknown as ReturnType<typeof CacheService.getRedisClient>);
    app = await createTestApp({ enableSwagger: true });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await db.user.deleteMany({ where: { id: { in: userIds } } });
    await app.close();
  });

  for (const surface of ['admin', 'shop'] as const) {
    it(surface + ' binds, signs in, checks UV and account state, lists and revokes', async () => {
      const role = surface === 'admin' ? 'ADMIN' : 'USER';
      const user = await createTestUser({ role }), other = await createTestUser({ role });
      userIds.push(user.id, other.id);
      const token = signJwt(user), otherToken = signJwt(other), origin = origins[surface];
      const send = (path: string, body: object = {}, bearer?: string, site = origin) => app.inject({
        method: 'POST', url: '/api/v1/auth/passkeys/' + path, payload: { surface, ...body },
        headers: { origin: site, ...(bearer ? { authorization: 'Bearer ' + bearer } : {}) },
      });
      const password = user.password;
      expect((await send('register/options', { password })).statusCode).toBe(401);
      const invalid = await send('register/options', { password: 'wrong' }, token);
      expect(invalid.statusCode).toBe(400);
      expect(invalid.json().error.code).toBe('INVALID_PASSWORD');
      expect((await send('login/options', {}, undefined, 'https://other.example.test')).statusCode).toBe(403);
      const wrong = surface === 'admin' ? 'shop' : 'admin';
      expect((await send('list', { surface: wrong }, token, origins[wrong])).statusCode).toBe(403);

      const auth = authenticator(origin);
      const start = await send('register/options', { password }, token);
      expect(start.statusCode).toBe(200);
      expect(start.headers['cache-control']).toBe('no-store');
      const { options, transactionId } = start.json().data;
      expect(options.authenticatorSelection).toMatchObject({ residentKey: 'required', userVerification: 'required' });
      expect(options.rp.id).toBe(new URL(origin).hostname);
      const record = { transactionId, credential: auth.register(options.challenge) };
      expect((await send('register/verify', record, otherToken)).statusCode).toBe(403);
      expect((await send('register/verify', record, token)).statusCode).toBe(200);
      expect((await send('register/verify', record, token)).statusCode).toBe(403);

      async function assertion(flags = 5, site = origin, counter = 0, handle = options.user.id) {
        const response = await send('login/options');
        expect(response.statusCode).toBe(200);
        const login = response.json().data;
        expect(login.options.userVerification).toBe('required');
        return { transactionId: login.transactionId, credential: auth.assert(login.options.challenge, handle, flags, site, counter) };
      }
      const valid = await assertion();
      const login = await send('login/verify', valid);
      expect(login.statusCode).toBe(200);
      expect(login.json().data).toMatchObject({ user: { id: user.id, role }, access_token: expect.any(String), refresh_token: expect.any(String) });
      expect((await send('login/verify', valid)).statusCode).toBe(403);
      expect((await send('login/verify', await assertion(1))).statusCode).toBe(403);
      expect((await send('login/verify', await assertion(5, origins[wrong]))).statusCode).toBe(403);
      expect((await send('login/verify', await assertion(5, origin, 0, 'wrong'))).statusCode).toBe(403);
      const broken = await assertion();
      broken.credential.response.signature = 'AA';
      expect((await send('login/verify', broken)).statusCode).toBe(403);
      expect((await send('login/verify', await assertion(5, origin, 2))).statusCode).toBe(200);
      expect((await send('login/verify', await assertion(5, origin, 1))).statusCode).toBe(403);

      await db.user.update({ where: { id: user.id }, data: { isActive: false } });
      expect((await send('login/verify', await assertion(5, origin, 3))).statusCode).toBe(403);
      await db.user.update({ where: { id: user.id }, data: { isActive: true } });
      const list = (await send('list', {}, token)).json().data.passkeys;
      expect(list).toEqual([{ id: expect.any(String), createdAt: expect.any(String) }]);
      expect((await send('list', {}, otherToken)).json().data.passkeys).toEqual([]);
      const id = list[0].id;
      expect((await send('remove', { id, password: other.password }, otherToken)).statusCode).toBe(403);
      const denied = await send('remove', { id, password: 'wrong' }, token);
      expect(denied.statusCode).toBe(400);
      expect(denied.json().error.code).toBe('INVALID_PASSWORD');
      expect((await send('remove', { id, password }, token)).statusCode).toBe(200);
      expect((await send('login/verify', await assertion(5, origin, 4))).statusCode).toBe(403);
    }, 30000);
  }
});
