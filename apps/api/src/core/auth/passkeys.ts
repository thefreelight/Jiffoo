import { createHash, randomBytes } from 'node:crypto';
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse,
  verifyRegistrationResponse, type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import { prisma } from '@/config/database';
import { CacheService } from '@/core/cache/service';
import { PasswordUtils } from '@/utils/password';
import { ApiError } from '@/utils/api-errors';
import { findAuthUserById } from './identity';

export type Surface = 'admin' | 'shop';
type Party = { surface: Surface; origin: string; rpID: string };
type Principal = { userId: string; sessionVersion: number; bearer: string };
const reject = () => new ApiError('FORBIDDEN');
const digest = (fields: (string | number)[]) => createHash('sha256').update(JSON.stringify(fields)).digest('base64url');
const timeout = 120000;

export function relyingParty(surface: Surface, origin: string | undefined): Party {
  const isAdmin = surface === 'admin';
  const configured = isAdmin ? process.env.ADMIN_URL : process.env.STOREFRONT_URL;
  const value = configured || (process.env.NODE_ENV === 'development' ? 'http://localhost:' + (isAdmin ? 3002 : 3003) : '');
  if (!value || !origin) throw reject();
  const url = new URL(value);
  // Never derive the RP from Host, Forwarded or client-supplied options.
  if (url.origin !== origin || (value !== origin && value !== origin + '/') ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === 'localhost'))) throw reject();
  return { surface, origin, rpID: url.hostname };
}

const userHandle = (p: Party, id: string) => digest(['passkey-user', p.surface, p.origin, id]);
const roleFor = (p: Party) => p.surface === 'admin' ? 'ADMIN' : 'USER';
const owner = (p: Party, userId: string) => ({ surface: p.surface, origin: p.origin, userId });

// Registration is attached to the exact access token, not just to an account.
// The token never leaves the request or becomes part of a Redis value.
const key = (p: Party, id: string, session?: Principal) => 'auth:passkey:' + digest([
  p.surface, p.origin, id, ...(session ? ['register', session.userId, session.sessionVersion, session.bearer] : ['login']),
]);

async function remember<T extends { challenge: string }>(p: Party, options: T, session?: Principal) {
  const transactionId = randomBytes(32).toString('base64url');
  const ok = await CacheService.getRedisClient().set(key(p, transactionId, session), options.challenge, 'PX', timeout, 'NX');
  if (!ok) throw reject();
  return { transactionId, options };
}

async function consume(p: Party, transactionId: string, session?: Principal) {
  const expectedChallenge = await CacheService.getRedisClient().getdel(key(p, transactionId, session));
  if (!expectedChallenge) throw reject();
  return { expectedChallenge, expectedOrigin: p.origin, expectedRPID: p.rpID, requireUserVerification: true };
}

async function reauthenticate(p: Party, session: Principal, password: string) {
  const user = await findAuthUserById(session.userId);
  if (!user || !user.isActive || user.removedAt || user.role !== roleFor(p) || user.sessionVersion !== session.sessionVersion) throw reject();
  if (!user.password || !await PasswordUtils.verify(password, user.password)) throw new ApiError('INVALID_PASSWORD');
  return user;
}

export async function registrationOptions(p: Party, session: Principal, password: string) {
  const user = await reauthenticate(p, session, password);
  const credentials = await prisma.passkeyCredential.findMany({ where: owner(p, user.id), select: { credentialId: true } });
  const options = await generateRegistrationOptions({
    rpID: p.rpID, rpName: p.surface === 'admin' ? 'Jiffoo Admin' : 'Jiffoo Shop',
    userID: new Uint8Array(Buffer.from(userHandle(p, user.id), 'base64url')),
    userName: user.email, userDisplayName: user.username || user.email,
    timeout, attestationType: 'none',
    authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
    excludeCredentials: credentials.map(c => ({ id: c.credentialId })),
  });
  return remember(p, options, session);
}

export async function registerPasskey(p: Party, session: Principal, transactionId: string, credential: RegistrationResponseJSON) {
  const result = await verifyRegistrationResponse({
    response: credential, ...await consume(p, transactionId, session), requireUserPresence: true,
  });
  if (!result.verified || result.registrationInfo.credential.id !== credential.id) throw reject();
  const { id, publicKey, counter } = result.registrationInfo.credential;
  // Serialize with recovery, account closure and staff removal. A stale
  // registration must not recreate a key after a session was revoked.
  await prisma.$transaction(async tx => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM public.users
      WHERE id = ${session.userId} AND role = ${roleFor(p)} AND "sessionVersion" = ${session.sessionVersion}
      AND "isActive" AND "removedAt" IS NULL AND "closedAt" IS NULL FOR UPDATE`;
    if (!rows.length) throw reject();
    await tx.passkeyCredential.create({ data: {
      ...owner(p, session.userId), credentialId: id, publicKey: Buffer.from(publicKey).toString('base64url'), counter,
    } });
  });
  return { completed: true };
}

export async function listPasskeys(p: Party, session: Principal) {
  const passkeys = await prisma.passkeyCredential.findMany({
    where: owner(p, session.userId), select: { id: true, createdAt: true }, orderBy: { createdAt: 'desc' },
  });
  return { passkeys };
}

export async function removePasskey(p: Party, session: Principal, id: string, password: string) {
  await reauthenticate(p, session, password);
  const removed = await prisma.passkeyCredential.deleteMany({
    where: { ...owner(p, session.userId), id, user: { sessionVersion: session.sessionVersion, isActive: true, removedAt: null, role: roleFor(p) } },
  });
  if (removed.count !== 1) throw reject();
  return { completed: true };
}

export async function loginOptions(p: Party) {
  return remember(p, await generateAuthenticationOptions({ rpID: p.rpID, timeout, userVerification: 'required' }));
}

export async function verifyPasskey(p: Party, transactionId: string, credential: AuthenticationResponseJSON) {
  const expected = await consume(p, transactionId);
  const saved = await prisma.passkeyCredential.findUnique({
    where: { credentialId: credential.id, origin: p.origin, surface: p.surface },
    include: { user: { select: { sessionVersion: true, role: true, isActive: true, removedAt: true, closedAt: true } } },
  });
  if (!saved || saved.user.role !== roleFor(p) || !saved.user.isActive || saved.user.removedAt || saved.user.closedAt ||
      credential.response.userHandle !== userHandle(p, saved.userId)) throw reject();
  const result = await verifyAuthenticationResponse({
    response: credential, ...expected,
    credential: {
      id: saved.credentialId, publicKey: new Uint8Array(Buffer.from(saved.publicKey, 'base64url')),
      counter: Number(saved.counter),
    },
  });
  if (!result.verified) throw reject();
  // This comparison rejects concurrent assertions against an obsolete counter.
  // Synced passkeys with constant zero counters rely on atomic challenge consumption.
  const updated = await prisma.passkeyCredential.updateMany({
    where: { id: saved.id, counter: saved.counter }, data: { counter: result.authenticationInfo.newCounter },
  });
  if (updated.count !== 1) throw reject();
  return { id: saved.userId, version: saved.user.sessionVersion };
}
