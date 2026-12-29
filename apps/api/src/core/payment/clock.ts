import type { Prisma } from '@prisma/client';
import { commerceClockOffsetMs } from '@/core/shared/commerce-clock';

export const PAYMENT_SESSION_LIFETIME_MS = 30 * 60 * 1_000;
export async function paymentNow(tx: Pick<Prisma.TransactionClient, '$queryRaw'>): Promise<Date> {
  const rows = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() + ${commerceClockOffsetMs()} * interval '1 millisecond' AS now`;
  return rows[0].now;
}
