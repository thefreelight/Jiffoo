import { clearNativePasswordResetCode, deliverNativePasswordResetCode, sendNativeVerificationCode, stageNativePasswordResetCode, verifyNativeEmailCode, verifyNativePasswordResetCode } from './email-verification';
import { consumeVerificationRateLimit, requestIp } from './auth-rate-limit';
import { recordNativeSecurityEvent, recordLoginAudit, recordNativeLoginSuccess } from './security-audit';
import { resolveNativeAdminAccess } from './admin-access';
import { openNativeAffiliatePartner } from './affiliate-open';

export interface NativeSmtpEnv {
  PASSKEY_ORIGINS?: string;
  SITE_NAME?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_SECURE?: string;
  SMTP_USER?: string;
  SMTP_USERNAME?: string;
  SMTP_PASS?: SecretsStoreSecret | string;
  SMTP_PASSWORD?: SecretsStoreSecret | string;
  SMTP_FROM?: string;
  SMTP_FROM_EMAIL?: string;
  SMTP_FROM_NAME?: string;
  SMTP_REPLY_TO?: string;
  /** Language of the account mails, a storefront locale; English when unset. */
  EMAIL_LOCALE?: string;
  /** "1" when somebody reads replies to the sending address. */
  EMAIL_REPLIES_MONITORED?: string;
  /** Local test-only escape hatch; production uses the Secrets Store binding. */
  JWT_SECRET_VALUE?: string;
}

export type NativeAuthEnv = Pick<Cloudflare.Env, 'DB' | 'JWT_SECRET'> & NativeSmtpEnv;

export interface NativeUser {
  id: string;
  email: string;
  username: string;
  role: string;
  avatar: string | null;
  password_salt: string;
  password_hash: string;
  password_iterations: number;
  is_active: number;
  migrated_at: string;
  updated_at: string;
  // 0078: 0 marks an identity-only account (no usable password). SELECT *
  // returns the column; identity login sets it, changePassword guards on it.
  password_set?: number;
  email_verified: number;
  verification_code_hash: string | null;
  verification_expires_at: string | null;
  verification_attempts: number;
}

export interface PublicUser {
  id: string;
  email: string;
  username: string;
  role: string;
  avatar?: string | null;
  emailVerified?: boolean;
}

export interface NativeSessionUser extends PublicUser {}

const encoder = new TextEncoder();

export async function getNativeJwtSecret(env: NativeAuthEnv): Promise<string> {
  if (env.JWT_SECRET_VALUE?.trim()) return env.JWT_SECRET_VALUE.trim();
  return env.JWT_SECRET.get();
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

function constantTimeEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index]! ^ right[index]!;
  return difference === 0;
}

async function derivePassword(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt.buffer as ArrayBuffer, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export async function createNativeBootstrapAdmin(
  env: NativeAuthEnv,
  input: { email: string; username: string; password: string },
): Promise<boolean> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iterations = 100_000;
  const hash = await derivePassword(input.password, salt, iterations);
  const now = new Date().toISOString();
  const result = await env.DB.prepare(
    `INSERT INTO native_users
      (id, email, username, role, password_salt, password_hash, password_iterations,
       is_active, migrated_at, updated_at, email_verified)
     SELECT ?1, ?2, ?3, 'SUPER_ADMIN', ?4, ?5, ?6, 1, ?7, ?7, 1
     WHERE NOT EXISTS (SELECT 1 FROM native_users WHERE role IN ('ADMIN', 'SUPER_ADMIN'))`,
  ).bind(crypto.randomUUID(), input.email, input.username, base64Url(salt), base64Url(hash), iterations, now).run();
  return (result.meta.changes ?? 0) === 1;
}

export async function upsertNativeUser(env: NativeAuthEnv, user: PublicUser, password: string): Promise<void> {
  const iterations = 100000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePassword(password, salt, iterations);
  await env.DB.prepare(
    `INSERT INTO native_users
      (id, email, username, role, avatar, password_salt, password_hash, password_iterations, is_active, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, CURRENT_TIMESTAMP)
     ON CONFLICT(email) DO UPDATE SET id = excluded.id, username = excluded.username,
       role = excluded.role, avatar = excluded.avatar, password_salt = excluded.password_salt,
       password_hash = excluded.password_hash, password_iterations = excluded.password_iterations,
       is_active = 1, updated_at = CURRENT_TIMESTAMP`,
  ).bind(
    user.id,
    user.email.toLowerCase(),
    user.username,
    user.role,
    user.avatar ?? null,
    base64Url(salt),
    base64Url(hash),
    iterations,
  ).run();
}

export async function createNativeUser(env: NativeAuthEnv, user: PublicUser, password: string): Promise<void> {
  const iterations = 100000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePassword(password, salt, iterations);
  await env.DB.prepare(
    `INSERT INTO native_users
      (id, email, username, role, avatar, password_salt, password_hash, password_iterations, is_active, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 1, CURRENT_TIMESTAMP)`,
  ).bind(
    user.id,
    user.email.toLowerCase(),
    user.username,
    user.role,
    user.avatar ?? null,
    base64Url(salt),
    base64Url(hash),
    iterations,
  ).run();
}

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Create (or resume) the restricted shopper identity used by guest checkout.
 * Guest orders still have a real owner in D1; the role prevents this session
 * from being treated as an admin or from bypassing order ownership checks.
 */
export async function createNativeGuest(
  env: NativeAuthEnv,
  input: { guestId?: string; installId?: string; deviceId?: string },
): Promise<{ user: PublicUser; guestId: string }> {
  const hint = input.guestId?.trim() || input.installId?.trim() || input.deviceId?.trim() || crypto.randomUUID();
  const digest = await sha256Hex(hint);
  const guestId = `guest_${digest.slice(0, 32)}`;
  const email = `${digest}@guest.bokmoo.invalid`;
  let user = await findNativeUserByEmail(env, email);
  if (!user) {
    const password = base64Url(crypto.getRandomValues(new Uint8Array(32)));
    const iterations = 100000;
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await derivePassword(password, salt, iterations);
    const id = crypto.randomUUID();
    await env.DB.prepare(
      `INSERT INTO native_users
       (id, email, username, role, password_salt, password_hash, password_iterations,
        is_active, migrated_at, updated_at, email_verified)
       VALUES (?1, ?2, ?3, 'GUEST', ?4, ?5, ?6, 1, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP, 1)`,
    ).bind(id, email, guestId, base64Url(salt), base64Url(hash), iterations).run();
    user = await findNativeUserByEmail(env, email);
  }
  if (!user || user.role !== 'GUEST' || !user.is_active || !user.email_verified) {
    throw new Error('Guest session could not be created');
  }
  return { user: nativePublicUser(user), guestId };
}

export async function findNativeUserByEmail(env: NativeAuthEnv, email: string): Promise<NativeUser | null> {
  return env.DB.prepare('SELECT * FROM native_users WHERE email = ?1')
    .bind(email.toLowerCase())
    .first<NativeUser>();
}

export async function findNativeUserByIdentifier(env: NativeAuthEnv, identifier: string): Promise<NativeUser | null> {
  const normalized = identifier.trim();
  if (normalized.includes('@')) return findNativeUserByEmail(env, normalized);
  const result = await env.DB.prepare('SELECT * FROM native_users WHERE username = ?1 LIMIT 2')
    .bind(normalized)
    .all<NativeUser>();
  return result.results.length === 1 ? result.results[0]! : null;
}

export async function findNativeUserById(env: NativeAuthEnv, id: string): Promise<NativeUser | null> {
  return env.DB.prepare('SELECT * FROM native_users WHERE id = ?1').bind(id).first<NativeUser>();
}

export async function verifyNativePassword(user: NativeUser, password: string): Promise<boolean> {
  const hash = await derivePassword(password, decodeBase64Url(user.password_salt), user.password_iterations);
  return constantTimeEqual(hash, decodeBase64Url(user.password_hash));
}

export async function updateNativePassword(env: NativeAuthEnv, userId: string, password: string): Promise<void> {
  const iterations = 100000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePassword(password, salt, iterations);
  await env.DB.prepare(
    `UPDATE native_users
     SET password_salt = ?1, password_hash = ?2, password_iterations = ?3, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?4`,
  ).bind(base64Url(salt), base64Url(hash), iterations, userId).run();
}

async function signJwt(secret: string, payload: Record<string, unknown>): Promise<string> {
  const header = base64Url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = base64Url(encoder.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${header}.${body}`));
  return `${header}.${body}.${base64Url(new Uint8Array(signature))}`;
}

async function verifyJwt(secret: string, token: string): Promise<Record<string, unknown> | null> {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, signature] = parts as [string, string, string];
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const expected = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`${header}.${body}`)));
    if (!constantTimeEqual(expected, decodeBase64Url(signature))) return null;
    const payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(body))) as Record<string, unknown>;
    if (typeof payload.exp !== 'number' || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    // Malformed bearer/refresh tokens are authentication failures, never Worker errors.
    return null;
  }
}

export async function authenticateNativeUser(request: Request, env: NativeAuthEnv): Promise<NativeSessionUser | null> {
  const authorization = request.headers.get('authorization');
  // The Shop client selects the account. A stale host-only guest cookie must
  // neither override its bearer nor authenticate a rejected bearer as another user.
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : cookie(request, 'auth_token');
  if (!token) return null;
  const secret = await getNativeJwtSecret(env);
  const payload = await verifyJwt(secret, token);
  if (!payload || payload.type === 'refresh' || payload.iss !== 'jiffoo-shop' || payload.aud !== 'shop') return null;
  if (typeof payload.userId !== 'string') return null;
  const user = await env.DB.prepare('SELECT * FROM native_users WHERE id = ?1').bind(payload.userId).first<NativeUser>();
  return user?.is_active && user.email_verified ? nativePublicUser(user) : null;
}

export async function loadNativeAdminAccount(env: NativeAuthEnv, userId: string): Promise<NativeSessionUser | null> {
  const user = await env.DB.prepare('SELECT * FROM native_users WHERE id = ?1').bind(userId).first<NativeUser>();
  if (!user?.is_active) return null;
  if (['ADMIN', 'SUPER_ADMIN'].includes(user.role)) return nativePublicUser(user);
  // Staff-provisioned accounts carry native_users.role='USER'; their admin
  // access lives in native_admin_memberships (e.g. SUPPORT_AGENT). Without
  // this membership path the whole staff management flow cannot log in.
  const membership = await env.DB.prepare(
    "SELECT role FROM native_admin_memberships WHERE user_id = ?1 AND status = 'ACTIVE'",
  ).bind(userId).first<{ role: string }>();
  if (membership) return { ...nativePublicUser(user), role: membership.role };
  return null;
}

export async function authenticateNativeAdmin(request: Request, env: NativeAuthEnv): Promise<NativeSessionUser | null> {
  const authorization = request.headers.get('authorization');
  const token = cookie(request, 'admin_auth_token') ?? (authorization?.startsWith('Bearer ') ? authorization.slice(7) : null);
  if (!token) return null;
  const secret = await getNativeJwtSecret(env);
  const payload = await verifyJwt(secret, token);
  if (!payload || payload.type === 'refresh' || payload.iss !== 'jiffoo-admin' || payload.aud !== 'admin') return null;
  if (typeof payload.userId !== 'string') return null;
  return loadNativeAdminAccount(env, payload.userId);
}

export async function createNativeSession(
  env: NativeAuthEnv,
  user: PublicUser,
  audience: 'shop' | 'admin' = 'shop',
): Promise<{ body: Record<string, unknown>; headers: Headers }> {
  const secret = await getNativeJwtSecret(env);
  const now = Math.floor(Date.now() / 1000);
  const issuer = audience === 'admin' ? 'jiffoo-admin' : 'jiffoo-shop';
  const accessCookie = audience === 'admin' ? 'admin_auth_token' : 'auth_token';
  const refreshCookie = audience === 'admin' ? 'admin_refresh_token' : 'refresh_token';
  const accessToken = await signJwt(secret, {
    userId: user.id, email: user.email, role: user.role, iss: issuer, aud: audience, iat: now, exp: now + 604800,
  });
  const refreshToken = await signJwt(secret, {
    userId: user.id, type: 'refresh', iss: issuer, aud: audience, iat: now, exp: now + 7776000,
  });
  const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' });
  headers.append('set-cookie', `${accessCookie}=${accessToken}; Path=/; Max-Age=604800; HttpOnly; Secure; SameSite=Lax`);
  headers.append('set-cookie', `${refreshCookie}=${refreshToken}; Path=/; Max-Age=7776000; HttpOnly; Secure; SameSite=Lax`);
  return {
    headers,
    body: {
      success: true,
      data: {
        user,
        access_token: accessToken,
        token_type: 'Bearer',
        expires_in: 604800,
        refresh_token: refreshToken,
        token: accessToken,
      },
    },
  };
}

function cookie(request: Request, name: string): string | null {
  const cookieHeader = request.headers.get('cookie') ?? '';
  for (const item of cookieHeader.split(';')) {
    const [key, ...value] = item.trim().split('=');
    if (key === name) return value.join('=');
  }
  return null;
}

export function nativePublicUser(user: NativeUser): PublicUser {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    role: user.role,
    avatar: user.avatar,
    emailVerified: user.email_verified === 1,
  };
}

export async function tryNativeAuth(
  request: Request,
  env: NativeAuthEnv,
  proxyRequest: () => Promise<Response>,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response | null> {
  let path = new URL(request.url).pathname;

  // The admin Open-Next app sends auth requests to /api/v1/auth/* because
  // its axios baseURL is /api, but native handlers expect /api/v1/admin/auth/*.
  // Remap only when the request originates from the admin app so shop paths
  // are unaffected.
  if (request.headers.get('x-app-type') === 'admin') {
    const adminPath = path.replace(/^\/api\/v1\/auth\//, '/api/v1/admin/auth/');
    if (adminPath !== path) path = adminPath;
  }

  const passkeys = /^\/api\/v1\/(?:(admin|shop)\/)?auth\/passkeys\/(.*)$/.exec(path);
  if (passkeys) {
    const { handlePasskeys } = await import('./passkeys');
    return handlePasskeys(request, env, passkeys[1] === 'admin' ? 'admin' : 'shop', passkeys[2]);
  }

  if (
    (path === '/api/v1/auth/guest' || path === '/api/v1/shop/auth/guest') &&
    request.method === 'POST'
  ) {
    const body = await request.clone().json<{ guestId?: string; installId?: string; deviceId?: string }>().catch(() => ({}));
    const guest = await createNativeGuest(env, body);
    const session = await createNativeSession(env, guest.user);
    const data = session.body.data as Record<string, unknown>;
    data.accountType = 'guest';
    data.guestId = guest.guestId;
    // Browser shops keep guests in separate storage, never in the account cookies.
    if (request.headers.get('x-app-type') === 'shop') session.headers.delete('set-cookie');
    const responseBody = { ...session.body, data };
    return new Response(JSON.stringify(responseBody), { status: 201, headers: session.headers });
  }

  if (path === '/api/v1/admin/auth/login' && request.method === 'POST') {
    const body = await request.clone()
      .json<{ identifier?: string; email?: string; password?: string }>()
      .catch(() => ({}) as { identifier?: string; email?: string; password?: string });
    const identifier = body.identifier?.trim() || body.email?.trim();
    if (!identifier || !body.password) {
      return Response.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Email and password are required' } },
        { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-auth' } },
      );
    }
    let user = await findNativeUserByIdentifier(env, identifier);
    if (!user) {
      // The legacy-origin bridge only applies while the upstream is reachable
      // and answers with a usable envelope; on a native instance the fallback
      // origin is self-referential, so any failure must fail soft to a native
      // 401 instead of surfacing the fallback's error page.
      let upstream: Response | null = null;
      try {
        upstream = await proxyRequest();
      } catch {
        upstream = null;
      }
      if (upstream?.ok) {
        try {
          const payload = await upstream.clone().json<{ data?: { user?: PublicUser } }>();
          if (payload.data?.user && ['ADMIN', 'SUPER_ADMIN'].includes(payload.data.user.role)) {
            await upsertNativeUser(env, payload.data.user, body.password);
            user = await findNativeUserByIdentifier(env, identifier);
          }
        } catch {
          // Non-JSON success envelope carries no bridgeable account.
        }
      }
      if (!user) {
        await recordLoginAudit(env, {
          action: 'login.failed',
          email: identifier,
          source: 'admin',
          ip: requestIp(request),
          userAgent: request.headers.get('user-agent'),
        });
        return Response.json(
          { success: false, error: { code: 'LOGIN_FAILED', message: 'Invalid credentials' } },
          { status: 401, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-auth' } },
        );
      }
    }
    const hash = await derivePassword(body.password, decodeBase64Url(user.password_salt), user.password_iterations);
    const adminAccount = user.is_active && constantTimeEqual(hash, decodeBase64Url(user.password_hash))
      ? await loadNativeAdminAccount(env, user.id)
      : null;
    if (!adminAccount) {
      await recordLoginAudit(env, {
        action: 'login.failed',
        email: user.email,
        userId: user.id,
        source: 'admin',
        ip: requestIp(request),
        userAgent: request.headers.get('user-agent'),
      });
      return Response.json(
        { success: false, error: { code: 'LOGIN_FAILED', message: 'Invalid credentials' } },
        { status: 401, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-auth' } },
      );
    }
    await recordNativeLoginSuccess(env, {
      email: user.email,
      userId: user.id,
      source: 'admin',
      ip: requestIp(request),
      userAgent: request.headers.get('user-agent'),
    });
    const session = await createNativeSession(env, adminAccount, 'admin');
    return new Response(JSON.stringify(session.body), { status: 200, headers: session.headers });
  }

  if (path === '/api/v1/admin/auth/change-password' && request.method === 'POST') {
    const user = await authenticateNativeAdmin(request, env);
    if (!user) return Response.json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }, { status: 401, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-auth' } });
    const body: { currentPassword?: string; newPassword?: string } = await request.clone()
      .json<{ currentPassword?: string; newPassword?: string }>()
      .catch(() => ({}));
    if (!body.currentPassword || !body.newPassword || body.newPassword.length < 8 || body.newPassword.length > 128) {
      return Response.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Current password and a new password between 8 and 128 characters are required' } }, { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-auth' } });
    }
    const nativeUser = await findNativeUserById(env, user.id);
    if (!nativeUser || !(await verifyNativePassword(nativeUser, body.currentPassword))) {
      return Response.json({ success: false, error: { code: 'INVALID_PASSWORD', message: 'Current password is incorrect' } }, { status: 401, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-auth' } });
    }
    await updateNativePassword(env, user.id, body.newPassword);
    await recordNativeSecurityEvent(env, {
      action: 'password.changed',
      email: nativeUser?.email ?? user.email,
      userId: user.id,
      source: 'admin',
      ip: requestIp(request),
    });
    return Response.json({ success: true, data: { passwordChanged: true, changedAt: new Date().toISOString() } }, { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-auth' } });
  }

  if (path === '/api/v1/admin/auth/refresh' && request.method === 'POST') {
    const body: { refresh_token?: string } = await request.clone().json<{ refresh_token?: string }>().catch(() => ({}));
    const token = cookie(request, 'admin_refresh_token') ?? body.refresh_token;
    if (!token) return null;
    const secret = await getNativeJwtSecret(env);
    const payload = await verifyJwt(secret, token);
    if (!payload || payload.type !== 'refresh' || payload.iss !== 'jiffoo-admin' || payload.aud !== 'admin' || typeof payload.userId !== 'string') return null;
    const account = await loadNativeAdminAccount(env, payload.userId);
    if (!account) return null;
    const session = await createNativeSession(env, account, 'admin');
    return new Response(JSON.stringify(session.body), { status: 200, headers: session.headers });
  }

  if (path === '/api/v1/admin/auth/me' && request.method === 'GET') {
    const token = cookie(request, 'admin_auth_token') ?? (request.headers.get('authorization')?.startsWith('Bearer ')
      ? request.headers.get('authorization')!.slice(7)
      : null);
    if (!token) return null;
    const secret = await getNativeJwtSecret(env);
    const payload = await verifyJwt(secret, token);
    if (!payload || payload.iss !== 'jiffoo-admin' || payload.aud !== 'admin' || typeof payload.userId !== 'string') return null;
    const account = await loadNativeAdminAccount(env, payload.userId);
    if (!account) return null;
    const access = await resolveNativeAdminAccess(env, account.id, account.role);
    return Response.json({ success: true, data: { ...account, isActive: true, permissions: access?.permissions ?? [] } }, {
      headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-auth' },
    });
  }

  if (path === '/api/v1/admin/auth/logout' && request.method === 'POST') {
    const headers = new Headers({ 'content-type': 'application/json', 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-auth' });
    headers.append('set-cookie', 'admin_auth_token=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
    headers.append('set-cookie', 'admin_refresh_token=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
    return new Response(JSON.stringify({ success: true, data: { loggedOut: true, timestamp: new Date().toISOString() } }), { headers });
  }

  if (
    (path === '/api/v1/auth/register' || path === '/api/v1/shop/auth/register') &&
    request.method === 'POST'
  ) {
    const body = await request.clone().json<{
      email?: string;
      password?: string;
      username?: string;
      firstName?: string;
      lastName?: string;
    }>();
    const email = body.email?.trim().toLowerCase();
    const password = body.password ?? '';
    if (!email || !email.includes('@') || password.length < 8) {
      return Response.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'A valid email and password are required' } },
        { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    const rate = await consumeVerificationRateLimit(request, env, 'register', email);
    if (!rate.allowed) return Response.json(
      { success: false, error: { code: 'RATE_LIMITED', message: 'Too many registration attempts. Try again later' } },
      { status: 429, headers: { 'retry-after': String(rate.retryAfter), 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
    );
    if (await findNativeUserByEmail(env, email)) {
      return Response.json(
        { success: false, error: { code: 'CONFLICT', message: 'An account already exists for this email' } },
        { status: 409, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    const emailPrefix = email.split('@')[0] || 'member';
    const requestedUsername = body.username?.trim();
    const displayName = [body.firstName?.trim(), body.lastName?.trim()].filter(Boolean).join(' ');
    const user: PublicUser = {
      id: crypto.randomUUID(),
      email,
      username: requestedUsername || displayName || emailPrefix,
      role: 'USER',
      avatar: null,
    };
    await createNativeUser(env, user, password);
    try {
      await sendNativeVerificationCode(env, user);
    } catch (error) {
      await env.DB.prepare('DELETE FROM native_users WHERE id = ?1 AND email_verified = 0').bind(user.id).run();
      return Response.json(
        { success: false, error: { code: 'EMAIL_UNAVAILABLE', message: error instanceof Error ? error.message : 'Verification email could not be sent' } },
        { status: 503, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    return Response.json(
      { success: true, data: { user: { ...user, emailVerified: false }, emailVerificationRequired: true }, message: 'Verification code sent' },
      { status: 201, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
    );
  }

  if (
    (path === '/api/v1/auth/verify-email/code' || path === '/api/v1/shop/auth/verify-email/code') &&
    request.method === 'POST'
  ) {
    const body = await request.clone().json().catch(() => ({})) as { email?: string; code?: string };
    const rate = await consumeVerificationRateLimit(request, env, 'verify', body.email || '');
    if (!rate.allowed) return Response.json(
      { success: false, error: { code: 'RATE_LIMITED', message: 'Too many verification attempts. Try again later' } },
      { status: 429, headers: { 'retry-after': String(rate.retryAfter), 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
    );
    const result = await verifyNativeEmailCode(env, body.email || '', body.code || '');
    if (!result.success) {
      return Response.json(
        { success: false, error: { code: 'VERIFICATION_FAILED', message: result.error } },
        { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    // Verified users land straight in their workspace: issue the same shop
    // session a password login would create instead of forcing a second
    // credential prompt.
    const verified = body.email ? await findNativeUserByEmail(env, body.email) : null;
    if (verified && verified.is_active) {
      // A storefront account is a partner by default: the account is real now, so it gets its partner account.
      // (The partner account is not opened at sign-up: an account whose e-mail never verifies is deleted again.)
      await openNativeAffiliatePartner(env, verified);
      const session = await createNativeSession(env, nativePublicUser(verified));
      return new Response(JSON.stringify({
        ...session.body,
        message: 'Email verified successfully',
      }), { status: 200, headers: session.headers });
    }
    return Response.json(
      { success: true, data: null, message: 'Email verified successfully' },
      { status: 200, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
    );
  }

  if (
    (path === '/api/v1/auth/resend-verification' || path === '/api/v1/shop/auth/resend-verification') &&
    request.method === 'POST'
  ) {
    const body = await request.clone().json().catch(() => ({})) as { email?: string };
    const rate = await consumeVerificationRateLimit(request, env, 'resend', body.email || '');
    if (!rate.allowed) return Response.json(
      { success: false, error: { code: 'RATE_LIMITED', message: 'Too many resend attempts. Try again later' } },
      { status: 429, headers: { 'retry-after': String(rate.retryAfter), 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
    );
    const user = body.email ? await findNativeUserByEmail(env, body.email) : null;
    if (!user || user.email_verified) {
      return Response.json(
        { success: false, error: { code: 'RESEND_FAILED', message: user ? 'Email is already verified' : 'User not found' } },
        { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    try {
      await sendNativeVerificationCode(env, nativePublicUser(user));
      return Response.json(
        { success: true, data: null, message: 'Verification email sent successfully' },
        { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    } catch (error) {
      return Response.json(
        { success: false, error: { code: 'EMAIL_UNAVAILABLE', message: error instanceof Error ? error.message : 'Verification email could not be sent' } },
        { status: 503, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
  }

  if (
    (path === '/api/v1/auth/forgot-password' || path === '/api/v1/shop/auth/forgot-password' || path === '/api/v1/admin/auth/forgot-password') &&
    request.method === 'POST'
  ) {
    const body = await request.clone().json().catch(() => ({})) as { email?: string };
    const email = body.email?.trim().toLowerCase() || '';
    if (!email.includes('@')) {
      return Response.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'A valid email is required' } },
        { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    const rate = await consumeVerificationRateLimit(request, env, 'forgot-password', email);
    if (!rate.allowed) return Response.json(
      { success: false, error: { code: 'RATE_LIMITED', message: 'Too many password reset attempts. Try again later' } },
      { status: 429, headers: { 'retry-after': String(rate.retryAfter), 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
    );
    const user = await findNativeUserByEmail(env, email);
    if (!user || user.role === 'GUEST') {
      // Never disclose whether an account exists.
      return Response.json(
        { success: true, data: { email }, message: 'If an account exists for this email, a password reset code has been sent' },
        { status: 200, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    try {
      // Stage the hashed code synchronously, then deliver over SMTP. Slow
      // relays must not hold the response open (a killed connection reads as
      // "sending failed" to the client while the email still goes out), so
      // when a waitUntil context exists the delivery runs detached.
      const value = await stageNativePasswordResetCode(env, nativePublicUser(user));
      const deliver = deliverNativePasswordResetCode(env, nativePublicUser(user), value);
      if (waitUntil) {
        waitUntil(deliver.catch((error) => {
          console.error(JSON.stringify({
            message: 'Password reset email delivery failed',
            error: error instanceof Error ? error.message : 'unknown',
          }));
        }));
      } else {
        await deliver;
      }
    } catch (error) {
      return Response.json(
        { success: false, error: { code: 'EMAIL_UNAVAILABLE', message: error instanceof Error ? error.message : 'Password reset email could not be sent' } },
        { status: 503, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    await recordNativeSecurityEvent(env, {
      action: 'password.reset_requested',
      email: user.email,
      userId: user.id,
      ip: requestIp(request),
    });
    return Response.json(
      { success: true, data: { email }, message: 'Password reset code sent' },
      { status: 200, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
    );
  }

  if (
    (path === '/api/v1/auth/reset-password' || path === '/api/v1/shop/auth/reset-password' || path === '/api/v1/admin/auth/reset-password') &&
    request.method === 'POST'
  ) {
    const body = await request.clone().json().catch(() => ({})) as { email?: string; code?: string; newPassword?: string; password?: string };
    const email = body.email?.trim().toLowerCase() || '';
    const newPassword = body.newPassword ?? body.password ?? '';
    if (!email.includes('@') || newPassword.length < 8) {
      return Response.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'A valid email, the verification code, and a new password of at least 8 characters are required' } },
        { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    const rate = await consumeVerificationRateLimit(request, env, 'reset-password', email);
    if (!rate.allowed) return Response.json(
      { success: false, error: { code: 'RATE_LIMITED', message: 'Too many password reset attempts. Try again later' } },
      { status: 429, headers: { 'retry-after': String(rate.retryAfter), 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
    );
    const result = await verifyNativePasswordResetCode(env, email, body.code || '');
    if (!result.success || !result.userId) {
      return Response.json(
        { success: false, error: { code: 'INVALID_CODE', message: result.error || 'Invalid email or verification code' } },
        { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    await updateNativePassword(env, result.userId, newPassword);
    await clearNativePasswordResetCode(env, result.userId);
    await recordNativeSecurityEvent(env, {
      action: 'password.reset',
      email,
      userId: result.userId,
      ip: requestIp(request),
    });
    return Response.json(
      { success: true, data: { passwordReset: true }, message: 'Password has been reset' },
      { status: 200, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
    );
  }

  if (
    (path === '/api/v1/auth/login' || path === '/api/v1/shop/auth/login') &&
    request.method === 'POST'
  ) {
    // A body that is not JSON, or that lacks either field, is a bad request — answered here like
    // every other branch of this handler. Returning null would hand the request to the CORE_ORIGIN
    // fallback, which on a native instance is this worker's own address: the request loops back
    // until the edge gives up (522) or the worker throws (500), and no login attempt is ever recorded.
    type LoginBody = { email?: unknown; password?: unknown };
    const body = await request.clone().json<LoginBody>().catch((): LoginBody => ({}));
    // Both fields, as non-empty strings: anything else (a number, an array) would reach the lookup and throw.
    const email = typeof body.email === 'string' ? body.email : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!email.trim() || !password) {
      return Response.json(
        { success: false, error: { code: 'VALIDATION_ERROR', message: 'Email and password are required' } },
        { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    const shopperIp = requestIp(request);
    const shopperUa = request.headers.get('user-agent');
    const user = await findNativeUserByEmail(env, email);
    if (!user) {
      await recordLoginAudit(env, {
        action: 'login.failed',
        email,
        source: 'storefront',
        ip: shopperIp,
        userAgent: shopperUa,
      });
      return Response.json(
        { success: false, error: { code: 'LOGIN_FAILED', message: 'Invalid credentials' } },
        { status: 401, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    const hash = await derivePassword(password, decodeBase64Url(user.password_salt), user.password_iterations);
    if (!user.is_active || !user.email_verified || !constantTimeEqual(hash, decodeBase64Url(user.password_hash))) {
      await recordLoginAudit(env, {
        action: 'login.failed',
        email: user.email,
        userId: user.id,
        source: 'storefront',
        ip: shopperIp,
        userAgent: shopperUa,
      });
      return Response.json(
        { success: false, error: { code: user.email_verified ? 'LOGIN_FAILED' : 'EMAIL_NOT_VERIFIED', message: user.email_verified ? 'Invalid credentials' : 'Email not verified' } },
        { status: 401, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
      );
    }
    await recordNativeLoginSuccess(env, {
      email: user.email,
      userId: user.id,
      source: 'storefront',
      ip: shopperIp,
      userAgent: shopperUa,
    });
    const session = await createNativeSession(env, nativePublicUser(user));
    return new Response(JSON.stringify(session.body), { status: 200, headers: session.headers });
  }

  if (
    (path === '/api/v1/auth/refresh' || path === '/api/v1/shop/auth/refresh') &&
    request.method === 'POST'
  ) {
    const body: { refresh_token?: string } = await request.clone().json<{ refresh_token?: string }>().catch(() => ({}));
    const token = body?.refresh_token ?? cookie(request, 'refresh_token');
    const expired = () => Response.json(
      { success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
      { status: 401, headers: { 'cache-control': 'no-store' } },
    );
    if (typeof token !== 'string' || !token) return expired();
    const secret = await getNativeJwtSecret(env);
    const payload = await verifyJwt(secret, token);
    if (!payload || payload.type !== 'refresh' || payload.iss !== 'jiffoo-shop' || payload.aud !== 'shop' || typeof payload.userId !== 'string') return expired();
    const user = await env.DB.prepare('SELECT * FROM native_users WHERE id = ?1').bind(payload.userId).first<NativeUser>();
    if (!user?.is_active || !user.email_verified) {
      return Response.json(
        { success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
        { status: 401, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth', 'cache-control': 'no-store' } },
      );
    }
    const session = await createNativeSession(env, nativePublicUser(user));
    return new Response(JSON.stringify(session.body), { status: 200, headers: session.headers });
  }

  if (
    (path === '/api/v1/auth/me' || path === '/api/v1/shop/auth/me') &&
    request.method === 'GET'
  ) {
    const user = await authenticateNativeUser(request, env);
    if (!user) {
      return Response.json(
        { success: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
        { status: 401, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth', 'cache-control': 'no-store' } },
      );
    }
    return Response.json(
      { success: true, data: { ...user, isActive: true } },
      { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' } },
    );
  }

  if (
    (path === '/api/v1/auth/logout' || path === '/api/v1/shop/auth/logout') &&
    request.method === 'POST'
  ) {
    const headers = new Headers({ 'content-type': 'application/json', 'x-jiffoo-runtime': 'cloudflare-native-d1-auth' });
    headers.append('set-cookie', 'auth_token=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
    headers.append('set-cookie', 'refresh_token=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax');
    return new Response(JSON.stringify({ success: true, data: { loggedOut: true, timestamp: new Date().toISOString() } }), { headers });
  }

  return null;
}
