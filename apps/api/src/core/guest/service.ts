import { createHash, randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { prisma } from '@/config/database';
import { env } from '@/config/env';
import { ApiError } from '@/utils/api-errors';
import { createNotification } from '@/core/notifications/service';
import { lockOrder } from '@/core/shared/locks';
import { lockActiveCustomer } from '@/core/account/address-book';
import { systemSettingsService } from '@/core/settings/service';
import { assignGuestOrder } from '@/core/order/guest-boundary';

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type GuestReader = Pick<Tx, 'checkoutGuestPrincipal' | 'systemSettings'>;
type OrderReader = Pick<Tx, 'guestOrderCredential' | 'order' | 'checkoutGuestPrincipal'>;
const sessionMs = 7 * 24 * 60 * 60 * 1000;
const recoveryMs = 20 * 60 * 1000;
const accessMs = 2 * 60 * 60 * 1000;
export const guestSessionCookie = 'jiffoo_guest_checkout';
export const guestAccessCookie = 'jiffoo_guest_order_access';
const credentialPattern = /^[A-Za-z0-9_-]{43}$/;
const secret = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest();

function cookie(request: FastifyRequest, name: string): string | undefined {
  return request.headers.cookie?.split(';').map(pair => pair.trim()).find(pair => pair.startsWith(`${name}=`))?.slice(name.length + 1);
}

export function assertGuestOrigin(request: FastifyRequest) {
  const origin = request.headers.origin;
  let expected: string;
  try { expected = new URL(env.STOREFRONT_URL).origin; } catch { throw new ApiError('FORBIDDEN'); }
  if (origin !== expected) throw new ApiError('FORBIDDEN');
}

function readCredential(request: FastifyRequest, header: string, name: string) {
  const explicit = request.headers[header];
  if (explicit !== undefined && (typeof explicit !== 'string' || !credentialPattern.test(explicit))) {
    throw new ApiError('UNAUTHORIZED');
  }
  if (typeof explicit === 'string') return digest(explicit);
  const token = cookie(request, name);
  if (!token) return undefined;
  if (!credentialPattern.test(token)) throw new ApiError('UNAUTHORIZED');
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) assertGuestOrigin(request);
  return digest(token);
}

export const guestSessionDigest = (request: FastifyRequest) => readCredential(request, 'x-checkout-guest', guestSessionCookie);
export type GuestAccess = { session?: ReturnType<typeof digest>; credential?: ReturnType<typeof digest> };
export function guestOrderAccessDigest(request: FastifyRequest): GuestAccess | null {
  const credential = readCredential(request, 'x-checkout-guest-access', guestAccessCookie);
  const session = guestSessionDigest(request);
  return credential || session ? { credential, session } : null;
}

export async function assertGuestCheckoutEnabled(tx: Pick<Tx, 'systemSettings'> = prisma) {
  if (!(await systemSettingsService.isGuestCheckoutEnabled(tx))) throw new ApiError('FORBIDDEN');
}

export async function requireGuestSession(request: FastifyRequest, tx: GuestReader = prisma) {
  const proof = guestSessionDigest(request);
  if (!proof) throw new ApiError('UNAUTHORIZED');
  await assertGuestCheckoutEnabled(tx);
  const principal = await tx.checkoutGuestPrincipal.findFirst({
    where: { sessionDigest: proof, expiresAt: { gt: new Date() }, revokedAt: null },
    select: { id: true },
  });
  if (!principal) throw new ApiError('UNAUTHORIZED');
  return principal;
}

async function findGuestOrderAccess(tx: OrderReader, orderId: string, proof: GuestAccess) {
  const order = await tx.order.findFirst({
    where: { id: orderId, userId: null, claimedAt: null, guestPrincipalId: { not: null } },
    select: { id: true, guestPrincipalId: true, customerEmail: true },
  });
  if (!order?.guestPrincipalId || !order.customerEmail) throw new ApiError('NOT_FOUND');
  const credential = proof.credential && await tx.guestOrderCredential.findFirst({
    where: { orderId, digest: proof.credential, purpose: 'ACCESS', revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, expiresAt: true },
  });
  const authorizedOrder = { ...order, guestPrincipalId: order.guestPrincipalId, customerEmail: order.customerEmail };
  if (credential) return { order: authorizedOrder, proof: { ...credential, kind: 'credential' as const } };
  const session = proof.session && await tx.checkoutGuestPrincipal.findFirst({
    where: { id: order.guestPrincipalId, sessionDigest: proof.session, revokedAt: null, expiresAt: { gt: new Date() } },
    select: { id: true, expiresAt: true },
  });
  if (session) return { order: authorizedOrder, proof: { ...session, kind: 'session' as const } };
  throw new ApiError('NOT_FOUND');
}

export async function requireGuestOrderAccess(tx: OrderReader, orderId: string, proof: GuestAccess) {
  return (await findGuestOrderAccess(tx, orderId, proof)).order;
}

/** The order is already locked. This proof row also fences revocation by cart merge. */
export async function lockGuestDeliveryProof(tx: OrderReader & Pick<Tx, '$queryRaw'>, orderId: string, proof: GuestAccess) {
  const admitted = await findGuestOrderAccess(tx, orderId, proof);
  const rows = admitted.proof.kind === 'credential'
    ? await tx.$queryRaw<{ expiresAt: Date }[]>`SELECT "expiresAt" FROM public.guest_order_credentials
        WHERE id = ${admitted.proof.id}::uuid AND "revokedAt" IS NULL FOR SHARE`
    : await tx.$queryRaw<{ expiresAt: Date }[]>`SELECT "expiresAt" FROM public.checkout_guest_principals
        WHERE id = ${admitted.proof.id}::uuid AND "revokedAt" IS NULL FOR SHARE`;
  if (!rows[0] || rows[0].expiresAt.getTime() <= Date.now()) throw new ApiError('NOT_FOUND');
  return { ...admitted.proof, expiresAt: rows[0].expiresAt };
}

export async function createGuestSession() {
  const token = secret(), expiresAt = new Date(Date.now() + sessionMs);
  await prisma.$transaction(async tx => {
    await assertGuestCheckoutEnabled(tx);
    await tx.checkoutGuestPrincipal.create({ data: { sessionDigest: digest(token), expiresAt } });
  });
  return { token, expiresAt };
}

export async function resolveGuestMerge(request: FastifyRequest, userId: string) {
  const proof = guestSessionDigest(request);
  if (!proof) throw new ApiError('UNAUTHORIZED');
  const guest = await prisma.checkoutGuestPrincipal.findFirst({
    where: { sessionDigest: proof, expiresAt: { gt: new Date() }, OR: [{ revokedAt: null }, { mergedIntoCustomerId: userId }] },
    select: { id: true },
  });
  if (!guest) throw new ApiError('UNAUTHORIZED');
  return guest.id;
}

export async function requestOrderRecovery(input: { orderNumber: string; email: string; purpose: 'RECOVER' | 'CLAIM' }) {
  await prisma.$transaction(async tx => {
    const candidate = await tx.order.findUnique({ where: { orderNumber: input.orderNumber }, select: { id: true } });
    if (!candidate) return;
    await lockOrder(tx, candidate.id);
    const order = await tx.order.findFirst({
      where: { id: candidate.id, userId: null, guestPrincipalId: { not: null }, customerEmail: { equals: input.email, mode: 'insensitive' } },
      select: { id: true, customerEmail: true, orderNumber: true },
    });
    if (!order?.customerEmail) return;
    const token = secret(), expiresAt = new Date(Date.now() + recoveryMs);
    await tx.guestOrderCredential.create({ data: { orderId: order.id, purpose: input.purpose, digest: digest(token), expiresAt } });
    const link = new URL('/guest-order/recover', env.STOREFRONT_URL);
    link.hash = new URLSearchParams({ token, purpose: input.purpose, orderId: order.id }).toString();
    await createNotification(tx, 'guest_order_recovery', null, order.customerEmail, { orderId: order.orderNumber },
      { secret: { link: link.toString() }, relatedType: 'order', relatedId: order.id });
  });
}

async function takeCredential(tx: Tx, orderId: string, token: string, purpose: 'RECOVER' | 'CLAIM') {
  const result = await tx.guestOrderCredential.updateMany({
    where: { orderId, digest: digest(token), purpose, usedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });
  if (result.count !== 1) throw new ApiError('NOT_FOUND');
}

export async function exchangeRecoveryToken(token: string) {
  return prisma.$transaction(async tx => {
    const row = await tx.guestOrderCredential.findUnique({ where: { digest: digest(token) }, select: { orderId: true } });
    if (!row) throw new ApiError('NOT_FOUND');
    await lockOrder(tx, row.orderId);
    const order = await tx.order.findFirst({ where: { id: row.orderId, userId: null, guestPrincipalId: { not: null } }, select: { id: true } });
    if (!order) throw new ApiError('NOT_FOUND');
    await takeCredential(tx, order.id, token, 'RECOVER');
    const access = secret(), expiresAt = new Date(Date.now() + accessMs);
    await tx.guestOrderCredential.create({ data: { orderId: order.id, purpose: 'ACCESS', digest: digest(access), expiresAt } });
    return { orderId: order.id, token: access, expiresAt };
  });
}

export async function claimGuestOrder(orderId: string, userId: string, token: string) {
  return prisma.$transaction(async tx => {
    await lockActiveCustomer(tx, userId);
    await lockOrder(tx, orderId);
    const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true, emailVerified: true } });
    const order = await tx.order.findUnique({ where: { id: orderId }, select: { userId: true, guestPrincipalId: true, customerEmail: true, claimedAt: true } });
    if (!user?.emailVerified || !order?.guestPrincipalId || order.customerEmail?.toLowerCase() !== user.email.toLowerCase()) {
      throw new ApiError('NOT_FOUND');
    }
    if (order.userId === userId && order.claimedAt) {
      const used = await tx.guestOrderCredential.findFirst({
        where: { orderId, digest: digest(token), purpose: 'CLAIM', usedAt: { not: null } }, select: { id: true },
      });
      if (!used) throw new ApiError('NOT_FOUND');
      return { orderId, claimed: true };
    }
    if (order.userId || order.claimedAt) throw new ApiError('NOT_FOUND');
    await takeCredential(tx, orderId, token, 'CLAIM');
    // Delivery providers may check the claim against PostgreSQL time. Using
    // the same authority avoids an apparently future claim on another host.
    const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
    await assignGuestOrder(tx, orderId, userId, now);
    await tx.guestOrderCredential.updateMany({ where: { orderId, revokedAt: null }, data: { revokedAt: now } });
    return { orderId, claimed: true };
  });
}
