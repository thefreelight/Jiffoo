import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { pbkdf2Sync } from 'node:crypto';
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
vi.mock('./security-audit', () => ({ recordNativeLoginSuccess: vi.fn() }));
const { createNativeSession, tryNativeAuth } = await import('./auth');
const sha = (data: string | Buffer) =>
  createHash('sha256').update(data).digest();
const encode = (data: Uint8Array) => Buffer.from(data).toString('base64url');

// WebAuthn none attestation and ES256 assertions signed by an ephemeral test
// authenticator. Keep the actual verification library and database in the path.
function authenticator(origin: string) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const cose = isoCBOR.encode(
    new Map<number, number | Uint8Array>([
      [1, 2],
      [3, -7],
      [-1, 1],
      [-2, new Uint8Array(Buffer.from(x!, 'base64url'))],
      [-3, new Uint8Array(Buffer.from(y!, 'base64url'))],
    ])
  );
  const rp = sha(new URL(origin).hostname);
  const cid = randomBytes(32);
  const base = {
    id: encode(cid),
    rawId: encode(cid),
    type: 'public-key',
    clientExtensionResults: {},
  };
  return {
    register(challenge: string) {
      const authData = Buffer.concat([
        rp,
        Buffer.from([0x45, 0, 0, 0, 0]),
        Buffer.alloc(16),
        Buffer.from([0, cid.length]),
        cid,
        cose,
      ]);
      const attestation = isoCBOR.encode(
        new Map<string, string | Uint8Array | Map<never, never>>([
          ['fmt', 'none'],
          ['attStmt', new Map<never, never>()],
          ['authData', new Uint8Array(authData)],
        ])
      );
      return {
        ...base,
        response: {
          clientDataJSON: encode(
            Buffer.from(
              JSON.stringify({ type: 'webauthn.create', challenge, origin })
            )
          ),
          attestationObject: encode(attestation),
        },
      };
    },
    assert(
      challenge: string,
      userHandle: string,
      flags = 5,
      location = origin,
      counter = 0
    ) {
      const client = Buffer.from(
        JSON.stringify({ type: 'webauthn.get', challenge, origin: location })
      );
      const authData = Buffer.concat([
        rp,
        Buffer.from([flags, 0, 0, 0, counter]),
      ]);
      return {
        ...base,
        response: {
          clientDataJSON: encode(client),
          userHandle,
          authenticatorData: encode(authData),
          signature: encode(
            sign('sha256', Buffer.concat([authData, sha(client)]), privateKey)
          ),
        },
      };
    },
  };
}

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(
    'create table runtime_metadata(key text primary key,value text,updated_at text)'
  );
  for (const file of [
    '0003_native_auth',
    '0017_native_auth_rate_limits',
    '0058_native_admin_staff',
    '0100_native_passkeys',
  ])
    db.exec(
      readFileSync(
        new URL('../migrations/' + file + '.sql', import.meta.url),
        'utf8'
      )
    );
  db.exec(
    'alter table native_users add column email_verified integer default 1'
  );
  const DB = {
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      return {
        bind(...a: any[]) {
          return {
            async first(k?: string) {
              const r = stmt.get(...a);
              return k ? r?.[k] ?? null : r ?? null;
            },
            async run() {
              return { meta: stmt.run(...a) };
            },
            async all() {
              return { results: stmt.all(...a) };
            },
          };
        },
      };
    },
    batch: (st: any[]) => Promise.all(st.map((x) => x.run())),
  };
  return {
    db,
    env: {
      DB,
      JWT_SECRET_VALUE: 'test-only',
      PASSKEY_ORIGINS: JSON.stringify({
        admin: ['https://admin.example.test'],
        shop: ['https://shop.example.test'],
      }),
    } as never,
  };
}
describe('Cloudflare passkey sessions', () => {
  for (const surface of ['shop', 'admin'] as const)
    it(
      surface +
        ' verifies signed assertions, requires reauthentication, separates origins and supports revocation',
      async () => {
        const { db, env } = fixture();
        try {
          const origin = 'https://' + surface + '.example.test',
            auth = authenticator(origin);
          const user = {
            id: 'u',
            username: 'user',
            email: 'user@example.test',
            avatar: null,
            role: surface === 'admin' ? 'ADMIN' : 'USER',
            emailVerified: true,
          };
          const password = 'test-only',
            salt = randomBytes(16);
          db.prepare(
            'insert into native_users(id,username,email,role,password_hash,password_salt,password_iterations) values(?,?,?,?,?,?,?)'
          ).run(
            user.id,
            user.username,
            user.email,
            user.role,
            encode(pbkdf2Sync(password, salt, 1000, 32, 'sha256')),
            encode(salt),
            1000
          );
          const session = await createNativeSession(env, user, surface);
          const token = (session.body.data as { access_token: string })
            .access_token;
          const proxy = vi.fn();
          async function send(
            path: string,
            data: object = {},
            site = origin,
            bearer = token
          ) {
            const req = new Request(
              'https://api.example.test/api/v1/auth/passkeys/' + path,
              {
                method: 'POST',
                headers: {
                  'x-app-type': surface,
                  origin: site,
                  'content-type': 'application/json',
                  authorization: 'Bearer ' + bearer,
                },
                body: JSON.stringify({ surface, ...data }),
              }
            );
            const r = await tryNativeAuth(req, env, proxy);
            expect(r?.headers.get('cache-control')).toBe('no-store');
            return {
              status: r?.status,
              data: ((await r!.json()) as any).data,
              headers: r!.headers,
            };
          }
          expect(
            (await send('status', {}, 'https://evil.example.test')).status
          ).toBe(404);
          expect((await send('list', {}, origin, 'invalid')).status).toBe(401);
          expect(
            (await send('register/options', { password: 'bad' })).status
          ).toBe(400);
          const start = await send('register/options', { password });
          expect(start.status).toBe(200);
          const { options, transactionId } = start.data;
          expect(options.authenticatorSelection.residentKey).toBe('required');
          const reg = {
            transactionId,
            credential: auth.register(options.challenge),
          };
          expect((await send('register/verify', reg)).status).toBe(200);
          expect((await send('register/verify', reg)).status).toBe(403);
          const proof = async (flags = 5, site = origin) => {
            const tx = await send('login/options');
            return {
              transactionId: tx.data.transactionId,
              credential: auth.assert(
                tx.data.options.challenge,
                options.user.id,
                flags,
                site
              ),
            };
          };
          expect((await send('login/verify', await proof(1))).status).toBe(403);
          expect(
            (
              await send(
                'login/verify',
                await proof(5, 'https://other.example.test')
              )
            ).status
          ).toBe(403);
          const valid = await proof();
          const signed = await send('login/verify', valid, origin, 'none');
          expect(signed.status).toBe(200);
          expect(signed.data.user.id).toBe('u');
          expect(signed.headers.get('set-cookie')).toContain(
            surface === 'admin' ? 'admin_auth_token=' : 'auth_token='
          );
          expect((await send('login/verify', valid)).status).toBe(403);
          const stored = (await send('list')).data.passkeys;
          expect(stored).toHaveLength(1);
          expect(Object.keys(stored[0]).sort()).toEqual(['createdAt', 'id']);
          expect(
            (await send('remove', { id: stored[0].id, password })).status
          ).toBe(200);
          expect((await send('login/verify', await proof())).status).toBe(403);
          const second = await send('register/options', { password });
          expect(
            (
              await send('register/verify', {
                transactionId: second.data.transactionId,
                credential: auth.register(second.data.options.challenge),
              })
            ).status
          ).toBe(200);
          db.exec("update native_users set password_hash='reset'");
          expect((await send('list')).data.passkeys).toHaveLength(0);
          expect(proxy).not.toHaveBeenCalled();
        } finally {
          db.close();
        }
      }
    );
});
