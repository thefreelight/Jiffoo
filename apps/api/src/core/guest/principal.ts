import type { prisma } from '@/config/database';
import type { Prisma } from '@prisma/client';
import { ApiError } from '@/utils/api-errors';

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export async function lockGuestCartPrincipal(tx: Pick<Tx, '$queryRaw'>, id: string) {
  const active = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM public.checkout_guest_principals WHERE id = ${id}::uuid
      AND "revokedAt" IS NULL AND "expiresAt" > clock_timestamp() FOR UPDATE`;
  if (!active.length) throw new ApiError('UNAUTHORIZED');
}

export async function wasGuestCartMerged(tx: Pick<Tx, '$queryRaw'>, id: string, customerId: string): Promise<boolean> {
  const state = await tx.$queryRaw<Array<{ mergedIntoCustomerId: string | null; cartMergedAt: Date | null }>>`
    SELECT "mergedIntoCustomerId", "cartMergedAt" FROM public.checkout_guest_principals
      WHERE id = ${id}::uuid FOR UPDATE`;
  return Boolean(state[0]?.cartMergedAt && state[0].mergedIntoCustomerId === customerId);
}

export async function finishGuestCartMerge(tx: Pick<Prisma.TransactionClient, 'checkoutGuestPrincipal'>, id: string, customerId: string) {
  const now = new Date();
  await tx.checkoutGuestPrincipal.update({
    where: { id }, data: { revokedAt: now, cartMergedAt: now, mergedIntoCustomerId: customerId },
  });
}
