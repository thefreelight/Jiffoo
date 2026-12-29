import type { prisma } from '@/config/database';
import { ApiError } from '@/utils/api-errors';

type Transaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Confirmation = {
  quoteId: string;
  transactionDigest: string;
  userId: string | null;
  guestPrincipalId?: string;
  staffId?: string;
  classification: 'NORMAL' | 'GIFT' | 'TEST';
  cart?: { id: string; revision: string };
};

/** The Order writer calls this inside its write transaction, independently of the HTTP route. */
export async function lockCheckoutConfirmation(tx: Transaction, input: Confirmation) {
  const [row] = await tx.$queryRaw<Array<{
    customerId: string | null; guestPrincipalId: string | null; createdByStaffId: string | null;
    cartId: string | null; cartRevision: bigint | null; source: string; confirmationDigest: Uint8Array;
    expiresAt: Date; invalidatedAt: Date | null; classification: string | null;
  }>>`
    SELECT q.*, p.snapshot ->> 'classification' AS classification
    FROM public.checkout_quotes q
    LEFT JOIN public.checkout_quote_payloads p ON p."quoteId" = q.id
    WHERE q.id = ${input.quoteId}::uuid FOR UPDATE OF q`;
  if (!row || row.customerId !== input.userId || row.guestPrincipalId !== (input.guestPrincipalId ?? null)
    || row.createdByStaffId !== (input.staffId ?? null)) throw new ApiError('NOT_FOUND');
  if (Buffer.from(row.confirmationDigest).toString('hex') !== input.transactionDigest
    || row.source !== (input.cart ? 'CART' : 'ITEMS')
    || row.cartId !== (input.cart?.id ?? null)
    || (row.cartRevision?.toString() ?? null) !== (input.cart?.revision ?? null)) throw new ApiError('QUOTE_CHANGED');
  return {
    async assertFresh() {
      const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
      if (row.invalidatedAt || row.expiresAt <= now || row.classification === null) throw new ApiError('QUOTE_EXPIRED');
      if (row.classification !== input.classification) throw new ApiError('QUOTE_CHANGED');
      const current = await tx.checkoutQuote.findUnique({ where: { id: input.quoteId }, select: { order: { select: { id: true } } } });
      if (current?.order) {
        throw new ApiError('QUOTE_CONSUMED');
      }
    },
  };
}
