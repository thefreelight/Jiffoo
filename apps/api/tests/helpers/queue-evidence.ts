import { prisma } from '@/config/database';
import { CORE_EVENT_TARGET } from '@/infra/events/core-subscriptions';

// Read-only evidence for failed assertions in the dedicated test database.
// IDs and provider identifiers are omitted; only eligibility and counts matter.
async function record(phase: string, read: () => Promise<object>) {
  if (process.env.VERIFY_QUEUE_EVIDENCE !== '1') return;
  const hostTime = new Date().toISOString();
  try {
    console.info(JSON.stringify({ event: 'verification-queue-evidence', phase, hostTime, ...(await read()) },
      (_key, value: unknown) => typeof value === 'bigint' ? value.toString() : value));
  } catch (error) {
    console.info(JSON.stringify({ event: 'verification-queue-evidence-unavailable', phase, hostTime,
      name: error instanceof Error ? error.name : 'UnknownError' }));
  }
}

export function recordCoreDeliveryQueue(phase: string, aggregateId?: string) {
  return record(phase, async () => ({
    queue: await prisma.$queryRaw`
      SELECT d.status, count(*) AS total,
        count(*) FILTER (WHERE d."nextAttemptAt" <= statement_timestamp() AND d.attempts < 8) AS due,
        count(*) FILTER (WHERE e."aggregateId" = ${aggregateId ?? null}) AS owned,
        count(*) FILTER (WHERE d."leaseUntil" > statement_timestamp()) AS live_leases,
        statement_timestamp() AS database_time
      FROM public.event_deliveries d JOIN public.event_records e ON e.id = d."eventId"
      WHERE d."installationId" = ${CORE_EVENT_TARGET} AND d.status IN ('PENDING', 'RUNNING')
      GROUP BY d.status`,
  }));
}

export function recordStorageCleanupQueue(phase: string, installationId: string, objectKey?: string) {
  return record(phase, async () => ({
    queue: await prisma.$queryRaw`
      SELECT count(*) AS total,
        count(*) FILTER (WHERE "installationId" = ${installationId}) AS owned,
        count(*) FILTER (WHERE "nextAttemptAt" <= statement_timestamp() AND ("leaseUntil" IS NULL OR "leaseUntil" <= statement_timestamp())) AS due,
        count(*) FILTER (WHERE "nextAttemptAt" < (SELECT "nextAttemptAt" FROM public.plugin_file_cleanup WHERE "objectKey" = ${objectKey ?? null})
          AND "nextAttemptAt" <= statement_timestamp() AND ("leaseUntil" IS NULL OR "leaseUntil" <= statement_timestamp())) AS older_due,
        statement_timestamp() AS database_time
      FROM public.plugin_file_cleanup WHERE status = 'PENDING'`,
    target: objectKey ? await prisma.pluginFileCleanup.findUnique({ where: { objectKey },
      select: { status: true, nextAttemptAt: true, leaseUntil: true, attempts: true, lastError: true } }) : null,
    quota: await prisma.pluginStorageQuota.findMany({ where: { installationId },
      select: { ownerType: true, usedBytes: true, reservedBytes: true }, orderBy: { ownerType: 'asc' }, take: 12 }),
  }));
}

export function recordReconciliationQueue(failingId: string, workingId: string, result: object) {
  return record('payment.reconciliation', async () => ({
    result,
    queue: await prisma.$queryRaw`
      SELECT status, count(*) AS total,
        count(*) FILTER (WHERE "nextReconcileAt" <= statement_timestamp() AND "closureObservationId" IS NULL
          AND ("leaseUntil" IS NULL OR "leaseUntil" <= statement_timestamp())) AS due,
        statement_timestamp() AS database_time FROM public.payments GROUP BY status`,
    targets: await prisma.payment.findMany({ where: { id: { in: [failingId, workingId] } },
      select: { status: true, attempts: true, createdAt: true, nextReconcileAt: true, leaseUntil: true }, orderBy: { attempts: 'desc' } }),
  }));
}
