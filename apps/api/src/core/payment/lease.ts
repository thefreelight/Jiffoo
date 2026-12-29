import { Prisma, type Payment } from '@prisma/client';
import { BACKLOG_SAMPLE_SIZE, sampleDueQueue } from '@/infra/queue-backlog';
import { commerceClockOffsetMs } from '@/core/shared/commerce-clock';
import { paymentAttemptStatusSets } from './service';
import { getPluginTimeoutMs } from '@/core/extensions/runtime/gateway-protection';
import { pluginDatabaseLimit } from '@/core/extensions/runtime/plugin-database-test-control';

export const PAYMENT_RECONCILIATION_LEASE_MS = 60_000;
export const PAYMENT_RECONCILIATION_MARGIN_MS = 1_000;
export interface PaymentLeaseClient { query(sql: string, values?: unknown[]): Promise<{ rows: any[] }>; }
export function paymentQueryTimeoutMs(): number { return pluginDatabaseLimit('invocationMs', getPluginTimeoutMs()); }
/**
 * The status list of the lease queries.
 *
 * The list is built from the published payment attempt statuses, so that a new
 * attempt status is added in one place. The values are compile time constants,
 * never user input, so the produced SQL text stays the same.
 */
function leaseStatusList(): string {
  return paymentAttemptStatusSets().leasableStatuses.map(status => `'${status}'`).join(',');
}

// This is the unleased due population before the configurable minimum age filter.
export const paymentReconciliationBacklog = () => sampleDueQueue(Prisma.sql`
  SELECT extract(epoch FROM statement_timestamp() - "nextReconcileAt") AS age
  FROM public.payments
  WHERE status IN (${Prisma.raw(leaseStatusList())}) AND "closureObservationId" IS NULL
    AND "nextReconcileAt" <= statement_timestamp() AND ("leaseUntil" IS NULL OR "leaseUntil" <= statement_timestamp())
  ORDER BY "nextReconcileAt", id LIMIT ${BACKLOG_SAMPLE_SIZE + 1}
`);
export async function claimPaymentReconciliations(client: PaymentLeaseClient, claimedBy: string, options: { limit?: number; minAgeMinutes?: number } = {}): Promise<Payment[]> {
  // attempts counts claims, including work later released before provider dispatch.
  const budget = Math.max(1, Math.floor(PAYMENT_RECONCILIATION_LEASE_MS / (paymentQueryTimeoutMs() + PAYMENT_RECONCILIATION_MARGIN_MS)));
  const result = await client.query(`WITH clock AS (SELECT clock_timestamp() + $1 * interval '1 millisecond' AS now), picked AS (
    SELECT p.id FROM public.payments p, clock c
    WHERE p.status IN (${leaseStatusList()}) AND p."closureObservationId" IS NULL AND p."nextReconcileAt" <= c.now
      AND (p."leaseUntil" IS NULL OR p."leaseUntil" <= c.now)
      AND ($2 <= 0 OR p."createdAt" <= (c.now AT TIME ZONE 'UTC') - $2 * interval '1 minute')
    ORDER BY p."nextReconcileAt", p.id LIMIT $3 FOR UPDATE OF p SKIP LOCKED
  ) UPDATE public.payments p SET "claimToken" = gen_random_uuid(), "claimedBy" = $4,
    "leaseUntil" = c.now + $5 * interval '1 millisecond', attempts = p.attempts + 1
    FROM picked, clock c WHERE p.id = picked.id RETURNING p.*`,
  [commerceClockOffsetMs(), options.minAgeMinutes ?? 2, Math.max(0, Math.min(options.limit ?? 100, budget)), claimedBy, PAYMENT_RECONCILIATION_LEASE_MS]);
  return result.rows as Payment[];
}
export async function paymentLeaseAllowsQuery(client: PaymentLeaseClient, payment: Pick<Payment, 'id' | 'claimToken'>): Promise<boolean> {
  const result = await client.query(`SELECT id FROM public.payments WHERE id = $1 AND status IN (${leaseStatusList()}) AND "claimToken" = $2::uuid
    AND "leaseUntil" - (clock_timestamp() + $3 * interval '1 millisecond') >= $4 * interval '1 millisecond'`,
  [payment.id, payment.claimToken, commerceClockOffsetMs(), paymentQueryTimeoutMs() + PAYMENT_RECONCILIATION_MARGIN_MS]);
  return result.rows.length === 1;
}
export async function releasePaymentReconciliation(client: PaymentLeaseClient, payment: Pick<Payment, 'id' | 'claimToken'>, delayMs = 60_000): Promise<void> {
  await client.query(`UPDATE public.payments SET "claimToken" = NULL, "claimedBy" = NULL, "leaseUntil" = NULL,
    "nextReconcileAt" = clock_timestamp() + ($3 + $4) * interval '1 millisecond'
    WHERE id = $1 AND status IN (${leaseStatusList()}) AND "claimToken" = $2::uuid`,
  [payment.id, payment.claimToken, commerceClockOffsetMs(), delayMs]);
}
