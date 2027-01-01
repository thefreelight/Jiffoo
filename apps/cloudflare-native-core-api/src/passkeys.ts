import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import {
  authenticateNativeAdmin,
  authenticateNativeUser,
  createNativeSession,
  findNativeUserById,
  loadNativeAdminAccount,
  nativePublicUser,
  verifyNativePassword,
  type NativeAuthEnv,
} from './auth';
import { consumeVerificationRateLimit, requestIp } from './auth-rate-limit';
import { recordNativeLoginSuccess } from './security-audit';

type Surface = 'admin' | 'shop';
const bytes = new TextEncoder();
const encode = (a: Uint8Array) =>
  btoa(String.fromCharCode(...a))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
async function digest(...values: unknown[]) {
  return encode(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        bytes.encode(JSON.stringify(values))
      )
    )
  );
}
const noStore = { 'cache-control': 'no-store' };
const ok = (data: unknown) =>
  Response.json({ success: true, data }, { headers: noStore });
const fail = (status = 403, code = 'FORBIDDEN') =>
  Response.json(
    { success: false, error: { code, message: 'Passkey request rejected' } },
    { status, headers: noStore }
  );

function trusted(env: NativeAuthEnv, surface: Surface, origin: string) {
  if (
    !env.PASSKEY_ORIGINS ||
    !origin ||
    !origin.startsWith('https://') ||
    new URL(origin).origin !== origin
  )
    return false;
  const allowed = JSON.parse(env.PASSKEY_ORIGINS) as Record<Surface, unknown>;
  const values = allowed[surface];
  const other = allowed[surface === 'admin' ? 'shop' : 'admin'];
  return (
    Array.isArray(values) &&
    values.includes(origin) &&
    !(Array.isArray(other) && other.includes(origin))
  );
}

export async function handlePasskeys(
  req: Request,
  env: NativeAuthEnv,
  surface: Surface,
  action: string
): Promise<Response> {
  try {
    const origin = req.headers.get('origin') || '';
    if (!trusted(env, surface, origin)) return fail(404, 'NOT_FOUND');
    if (
      req.method !== 'POST' ||
      !req.headers.get('content-type')?.startsWith('application/json')
    )
      return fail();
    if (
      ![
        'status',
        'register/options',
        'register/verify',
        'login/options',
        'login/verify',
        'list',
        'remove',
      ].includes(action)
    )
      return fail(404, 'NOT_FOUND');
    if (action === 'status') return ok({ enabled: true });
    if (Number(req.headers.get('content-length')) > 65536) return fail(413);
    const raw = await req.text();
    if (raw.length > 65536) return fail(413);
    const body = JSON.parse(raw) as Record<string, unknown>;
    if (body.surface !== surface) return fail();
    const admin = surface === 'admin';
    const login = action.startsWith('login/');
    const account = login
      ? null
      : await (admin ? authenticateNativeAdmin : authenticateNativeUser)(
          req,
          env
        );
    if (!login && !account) return fail(401, 'UNAUTHORIZED');
    const owner = account ? await findNativeUserById(env, account.id) : null;
    if (!login && (!owner?.is_active || (!admin && !owner.email_verified)))
      return fail();
    const rpID = new URL(origin).hostname;
    const userHandle = (uid: string) =>
      digest('passkey-user', surface, origin, uid);
    if (action === 'list' && owner) {
      const records = await env.DB.prepare(
        'SELECT id, created_at AS createdAt FROM native_passkeys WHERE user_id=? AND surface=? AND origin=? ORDER BY created_at DESC'
      )
        .bind(owner.id, surface, origin)
        .all();
      return ok({ passkeys: records.results });
    }
    const reauth = action === 'register/options' || action === 'remove';
    const rate = await consumeVerificationRateLimit(
      req,
      env,
      reauth ? 'passkey-password' : 'passkey',
      owner?.id || requestIp(req)
    );
    if (!rate.allowed) return fail(429, 'RATE_LIMITED');
    if (
      reauth &&
      (!owner ||
        owner.password_set === 0 ||
        typeof body.password !== 'string' ||
        !body.password ||
        body.password.length > 1024 ||
        !(await verifyNativePassword(owner, body.password)))
    )
      return fail(400, 'INVALID_PASSWORD');
    if (action === 'remove' && owner) {
      if (typeof body.id !== 'string') return fail();
      const result = await env.DB.prepare(
        'DELETE FROM native_passkeys WHERE id=? AND user_id=? AND origin=? AND surface=?'
      )
        .bind(body.id, owner.id, origin, surface)
        .run();
      return result.meta.changes === 1 ? ok({ completed: true }) : fail();
    }
    // A registration belongs to one user, origin, active login and password generation.
    const binding = (id: string) =>
      digest(
        'passkey-v1',
        surface,
        origin,
        id,
        login
          ? 'login'
          : [
              owner?.id,
              owner?.password_hash,
              account?.role,
              req.headers.get('authorization'),
              req.headers
                .get('cookie')
                ?.split(';')
                .map((v) => v.trim())
                .find((v) =>
                  v.startsWith(admin ? 'admin_auth_token=' : 'auth_token=')
                ),
            ]
      );
    const timeout = 120000;
    if (action.endsWith('/options')) {
      const transactionId = encode(crypto.getRandomValues(new Uint8Array(32)));
      const options = owner
        ? await generateRegistrationOptions({
            rpID,
            rpName: env.SITE_NAME || rpID,
            userID: Uint8Array.from(
              atob(
                (await userHandle(owner.id))
                  .replace(/-/g, '+')
                  .replace(/_/g, '/')
              ),
              (c) => c.charCodeAt(0)
            ),
            userName: owner.email,
            timeout,
            attestationType: 'none',
            authenticatorSelection: {
              residentKey: 'required',
              userVerification: 'required',
            },
            excludeCredentials: (
              await env.DB.prepare(
                'SELECT credential_id AS id FROM native_passkeys WHERE user_id=? AND surface=? AND origin=?'
              )
                .bind(owner.id, surface, origin)
                .all<{ id: string }>()
            ).results,
          })
        : await generateAuthenticationOptions({
            rpID,
            timeout,
            userVerification: 'required',
          });
      await env.DB.batch([
        env.DB.prepare(
          'DELETE FROM native_passkey_challenges WHERE expires_at<=?'
        ).bind(Date.now()),
        env.DB.prepare(
          'INSERT INTO native_passkey_challenges(binding,challenge,expires_at) VALUES(?,?,?)'
        ).bind(
          await binding(transactionId),
          options.challenge,
          Date.now() + timeout
        ),
      ]);
      return ok({ options, transactionId });
    }
    if (
      typeof body.transactionId !== 'string' ||
      !/^[\w-]{43}$/.test(body.transactionId)
    )
      return fail();
    const expectedChallenge = await env.DB.prepare(
      'DELETE FROM native_passkey_challenges WHERE binding=? AND expires_at>? RETURNING challenge'
    )
      .bind(await binding(body.transactionId), Date.now())
      .first<string>('challenge');
    if (!expectedChallenge) return fail();
    const check = {
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    };
    if (owner) {
      const response = body.credential as RegistrationResponseJSON;
      const result = await verifyRegistrationResponse({
        response,
        ...check,
        requireUserPresence: true,
      });
      if (
        !result.verified ||
        result.registrationInfo.credential.id !== response.id
      )
        return fail();
      const { id, publicKey, counter } = result.registrationInfo.credential;
      const created = await env.DB.prepare(
        `INSERT INTO native_passkeys(id,user_id,surface,origin,credential_id,public_key,counter,created_at)
        SELECT ?,id,?,?,?,?,?,? FROM native_users WHERE id=? AND password_hash=? AND is_active=1 AND role=?
        AND (?='shop' AND email_verified=1 OR ?='admin' AND (role IN ('ADMIN','SUPER_ADMIN') OR EXISTS
        (SELECT 1 FROM native_admin_memberships WHERE user_id=native_users.id AND status='ACTIVE' AND role=?)))`
      )
        .bind(
          crypto.randomUUID(),
          surface,
          origin,
          id,
          encode(publicKey),
          counter,
          new Date().toISOString(),
          owner.id,
          owner.password_hash,
          owner.role,
          surface,
          surface,
          account!.role
        )
        .run();
      return created.meta.changes === 1 ? ok({ completed: true }) : fail();
    }
    const response = body.credential as AuthenticationResponseJSON;
    if (!response || typeof response.id !== 'string') return fail();
    const stored = await env.DB.prepare(
      'SELECT id,user_id,public_key,counter FROM native_passkeys WHERE credential_id=? AND origin=? AND surface=?'
    )
      .bind(response.id, origin, surface)
      .first<{
        id: string;
        user_id: string;
        public_key: string;
        counter: number;
      }>();
    if (
      !stored ||
      response.response.userHandle !== (await userHandle(stored.user_id))
    )
      return fail();
    const proof = await verifyAuthenticationResponse({
      response,
      ...check,
      credential: {
        id: response.id,
        counter: stored.counter,
        publicKey: Uint8Array.from(
          atob(stored.public_key.replace(/-/g, '+').replace(/_/g, '/')),
          (c) => c.charCodeAt(0)
        ),
      },
    });
    if (!proof.verified) return fail();
    const user = await findNativeUserById(env, stored.user_id);
    if (!user?.is_active || (!admin && !user.email_verified)) return fail();
    const principal = admin
      ? await loadNativeAdminAccount(env, user.id)
      : nativePublicUser(user);
    if (!principal) return fail();
    const changed = await env.DB.prepare(
      'UPDATE native_passkeys SET counter=? WHERE id=? AND counter=?'
    )
      .bind(proof.authenticationInfo.newCounter, stored.id, stored.counter)
      .run();
    if (changed.meta.changes !== 1) return fail();
    await recordNativeLoginSuccess(env, {
      email: user.email,
      userId: user.id,
      source: admin ? 'admin' : 'storefront',
      ip: requestIp(req),
      userAgent: req.headers.get('user-agent'),
    });
    const session = await createNativeSession(env, principal, surface);
    session.headers.set('cache-control', 'no-store');
    return Response.json(session.body, { headers: session.headers });
  } catch {
    return fail();
  }
}
