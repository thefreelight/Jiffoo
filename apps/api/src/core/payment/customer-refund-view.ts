import type { prisma } from '@/config/database';
import { canonicalAmount } from '@/core/shared/paid-order';

type RefundReader = Pick<typeof prisma, 'refund'>;

/** Called only after the owning order read has authorized the order. */
export async function readCustomerRefundView(tx: RefundReader, orderId: string) {
  const rows = await tx.refund.findMany({
    where: { orderId, OR: [
      { status: 'COMPLETED', ledger: { some: { eventType: 'SUCCEEDED' } } },
      { status: 'PENDING', origin: { in: ['PROVIDER_OBSERVED', 'PROVIDER_REQUESTED'] } },
    ] },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { status: true, currency: true, amount: true, createdAt: true, completedAt: true },
  });
  return rows.map(row => ({
    status: row.status === 'COMPLETED' ? 'completed' as const : 'pending' as const,
    currency: row.currency,
    amount: canonicalAmount(row.amount, row.currency),
    occurredAt: (row.completedAt ?? row.createdAt).toISOString(),
  }));
}
