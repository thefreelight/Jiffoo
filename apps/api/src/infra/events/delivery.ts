import { randomUUID } from 'node:crypto';
import { Prisma, type EventDelivery } from '@prisma/client';
import { prisma } from '@/config/database';
import { createWorkerProgress, withOperationStage } from '@/infra/operation-stage';
import { observeTransactionEntry } from '@/infra/prisma-slow-query-extension';
import { parseEventPayload, type EventKey, type PluginEvent } from '@jiffoo/shared';
import { deliverInstallationEvent } from '@/core/extensions/runtime/plugin-runtime';
import type { EventTransaction } from './emit';
import { redactPluginFailure } from '@/core/extensions/runtime/failure';
import { observeWorkerShutdownForTest } from '../worker-shutdown';
import { CORE_PROCESS_ALIVE_STATES } from '@/infra/core-process';
import { CORE_EVENT_TARGET } from './core-subscriptions';

export const EVENT_HANDLER_TIMEOUT_MS = 30_000;
export const EVENT_LEASE_SECONDS = 60;
/**
 * The milliseconds between two renewals of the lease of a running delivery.
 *
 * A third of the lease leaves two renewals of margin before the lease of a
 * delivery that is still running would expire.
 */
export const EVENT_LEASE_RENEWAL_INTERVAL_MS = Math.floor((EVENT_LEASE_SECONDS * 1000) / 3);
export const EVENT_POLL_INTERVAL_MS = 1_000;
export const EVENT_BATCH_SIZE = 16;
export const EVENT_RETRY_SECONDS = [60, 300, 900, 3600, 10800, 21600, 43200] as const;
export const EVENT_MAX_ATTEMPTS = 8;
/**
 * The share of the ladder value that the jitter of one retry may add.
 */
export const EVENT_RETRY_JITTER_RATIO = 0.2;
/**
 * The jitter of one event delivery retry, in seconds.
 *
 * The jitter is bounded by the share of the ladder value and it is only ever
 * added: a retry is delayed, never scheduled earlier than the ladder allows.
 * A fleet whose plugin failed together therefore does not retry together.
 */
export function eventRetryJitterSeconds(baseSeconds: number): number {
  return Math.floor(Math.random() * baseSeconds * EVENT_RETRY_JITTER_RATIO);
}
/**
 * The delay of the next delivery attempt of an event, in seconds.
 *
 * The ladder value of the attempt carries a bounded jitter, so the deliveries
 * of a fleet that failed together spread over the window of the ladder.
 */
export function eventRetryDelaySeconds(attempts: number): number {
  const rung = Math.min(Math.max(1, Math.trunc(attempts)), EVENT_RETRY_SECONDS.length) - 1;
  const base = EVENT_RETRY_SECONDS[rung];
  return base + eventRetryJitterSeconds(base);
}
/**
 * The milliseconds an event transaction may hold its connection.
 *
 * The claim transaction claims a batch of deliveries and the failure
 * transaction writes the failure of one delivery, so the timeout is sized for
 * a batch of deliveries.
 */
const EVENT_TRANSACTION_TIMEOUT_MS = 30_000;
/**
 * The milliseconds an event transaction waits for a free connection of the pool.
 */
const EVENT_TRANSACTION_MAX_WAIT_MS = 10_000;
let testHandlerTimeoutMs: number | undefined;
export function setEventDeliveryTimeoutForTest(enabled: boolean, value?: number): void {
  if (process.env.NODE_ENV !== 'test' || !enabled) throw new Error('Event timeout controls require an explicit test switch');
  if (value !== undefined && (!Number.isInteger(value) || value <= 0 || value >= EVENT_LEASE_SECONDS * 1000)) throw new Error('Invalid event test timeout');
  testHandlerTimeoutMs = value;
}
// Limit planner tuning to the claim transaction; its ordered index needs no sort.
export const EVENT_CLAIM_PLANNER_SQL = 'SET LOCAL enable_sort = off';

export const CLAIM_EVENT_DELIVERIES_SQL = `
WITH RECURSIVE installations AS (
  (SELECT "installationId" FROM event_deliveries
   WHERE status = 'PENDING' AND "nextAttemptAt" <= statement_timestamp() AND attempts < 8
   ORDER BY "installationId" LIMIT 1)
  UNION ALL
  SELECT next."installationId" FROM installations previous
  CROSS JOIN LATERAL (
    SELECT "installationId" FROM event_deliveries
    WHERE status = 'PENDING' AND "installationId" > previous."installationId"
      AND "nextAttemptAt" <= statement_timestamp() AND attempts < 8
    ORDER BY "installationId" LIMIT 1
  ) next
), picked AS MATERIALIZED (
  SELECT candidate.ctid FROM installations i
  CROSS JOIN LATERAL (
    SELECT d.ctid FROM event_deliveries d
    WHERE d.status = 'PENDING' AND d."installationId" = i."installationId"
      AND d."nextAttemptAt" <= statement_timestamp() AND d.attempts < 8
      AND NOT (i."installationId" = ANY($1::text[]))
    ORDER BY d."nextAttemptAt", d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
  ) candidate LIMIT $2
)
UPDATE event_deliveries d SET status = 'RUNNING', attempts = d.attempts + 1,
  "claimedBy" = $3, "claimToken" = $4,
  "leaseUntil" = statement_timestamp() + interval '60 seconds'
WHERE d.ctid = ANY(ARRAY(SELECT ctid FROM picked)) AND d.status = 'PENDING' RETURNING d.*`;

export async function claimEventDeliveries(
  workerId: string, excluded: string[] = [], limit = EVENT_BATCH_SIZE,
): Promise<EventDelivery[]> {
  return observeTransactionEntry(entered => prisma.$transaction(async (tx) => {
    entered();
    await withOperationStage('event.claim.prepare', async () => tx.$executeRawUnsafe(EVENT_CLAIM_PLANNER_SQL));
    return tx.$queryRawUnsafe<EventDelivery[]>(
      CLAIM_EVENT_DELIVERIES_SQL, excluded, Math.min(EVENT_BATCH_SIZE, Math.max(0, limit)), workerId, randomUUID(),
    );
  }, { maxWait: EVENT_TRANSACTION_MAX_WAIT_MS, timeout: EVENT_TRANSACTION_TIMEOUT_MS }));
}

/**
 * The milliseconds of the window in which a renewal failure is recorded once.
 *
 * A database outage fails the renewal of every running delivery on every
 * interval, so one record per window per delivery keeps the failure visible
 * without flooding the log.
 */
export const EVENT_RENEWAL_FAILURE_LOG_WINDOW_MS = 60_000;
/**
 * The renewal of the lease of a running delivery.
 */
export type EventDeliveryLeaseRenewal = (delivery: Pick<EventDelivery, 'id' | 'claimToken'>) => Promise<number>;
/**
 * Extend the lease of a delivery whose handler is still running.
 *
 * The handler of a plugin cannot be cancelled, so it can outlive the lease
 * that was taken for it. Without the renewal the lease would expire while
 * the handler runs, the recovery would take the row and the event would be
 * handed to the plugin a second time.
 *
 * The renewal is fenced by the claim token of the delivery: it only ever
 * extends the row that this worker owns. A row that another worker has
 * taken in the meantime is left alone, and the lease of a worker that died
 * still expires, so the recovery of an abandoned delivery keeps working.
 */
export async function renewEventDeliveryLease(delivery: Pick<EventDelivery, 'id' | 'claimToken'>): Promise<number> {
  return prisma.$executeRaw`
    UPDATE event_deliveries SET "leaseUntil" = statement_timestamp() + ${EVENT_LEASE_SECONDS} * interval '1 second'
    WHERE id = ${delivery.id} AND status = 'RUNNING' AND "claimToken" = ${delivery.claimToken}
  `;
}

async function finishFailure(transaction: EventTransaction, delivery: EventDelivery, error: string): Promise<void> {
  error = await redactPluginFailure('', error, delivery.installationId);
  const tx = transaction as Prisma.TransactionClient;
  const final = delivery.attempts >= EVENT_MAX_ATTEMPTS;
  const delay = final ? 0 : eventRetryDelaySeconds(delivery.attempts);
  const changed = await tx.$executeRaw`
    UPDATE event_deliveries SET status = ${final ? 'FAILED' : 'PENDING'}::"EventDeliveryStatus",
      "lastError" = ${error}, "nextAttemptAt" = statement_timestamp() + ${delay} * interval '1 second',
      "finishedAt" = CASE WHEN ${final} THEN statement_timestamp() ELSE NULL END,
      "leaseUntil" = NULL, "claimToken" = NULL, "claimedBy" = NULL
    WHERE id = ${delivery.id} AND status = 'RUNNING' AND "claimToken" = ${delivery.claimToken}
  `;
  if (final && changed) await tx.$executeRaw`
    UPDATE plugin_installations SET "lastFailureAt" = (
      SELECT "finishedAt" AT TIME ZONE 'UTC' FROM event_deliveries WHERE id = ${delivery.id}
    ), "lastFailureMessage" = ${error}
    WHERE id = ${delivery.installationId}
  `;
}

/**
 * Release the leases of the deliveries that are in flight.
 *
 * A forced shutdown leaves the deliveries that were in flight with a lease
 * that expires in a minute, so the next instance waits for that lease before
 * it can reclaim the rows. The forced path expires the lease at once: the
 * rows are reclaimable in the next sweep.
 *
 * Only the rows whose owner is gone are released: the rows of this instance,
 * which is leaving, and the rows of an owner that no longer holds a
 * registration that may still be alive. An owner that is registered as alive
 * or as suspect keeps its rows: a suspect process may still be running, so
 * its rows are never taken from it, and a delivery is never duplicated.
 */
export async function releaseEventDeliveryLeases(instanceId: string): Promise<number> {
  return prisma.$executeRaw`
    UPDATE public.event_deliveries d SET "leaseUntil" = clock_timestamp() - interval '1 millisecond'
    WHERE d.status = 'RUNNING' AND d."claimedBy" IS NOT NULL AND (
      d."claimedBy" = ${instanceId}
      OR NOT EXISTS (
        SELECT 1 FROM public.core_processes p
        WHERE p."instanceId"::text = d."claimedBy"
          AND p.state IN (${Prisma.join(CORE_PROCESS_ALIVE_STATES)})))`;
}

export async function recoverEventLeases(): Promise<number> {
  // The recovery transaction reclaims up to one hundred expired deliveries and
  // writes the failure of each of them, reading the plugin installation for
  // the deliveries that reached their last attempt. The timeout is sized for
  // that work: a slow database rolls the transaction back instead of holding
  // it open, and the next poll reclaims the leases that were not recovered.
  return prisma.$transaction(async (tx) => {
    const expired = await tx.$queryRaw<EventDelivery[]>`
      SELECT * FROM event_deliveries WHERE status = 'RUNNING' AND "leaseUntil" <= statement_timestamp()
      ORDER BY "leaseUntil", id LIMIT 100 FOR UPDATE SKIP LOCKED
    `;
    for (const delivery of expired) await finishFailure(tx, delivery, 'Event delivery lease expired');
    return expired.length;
  }, { maxWait: EVENT_TRANSACTION_MAX_WAIT_MS, timeout: EVENT_TRANSACTION_TIMEOUT_MS });
}

export class EventDeliveryEngine {
  readonly progress = createWorkerProgress();
  readonly timeoutMs: number;
  readonly renewalIntervalMs: number;
  private readonly renewLease: EventDeliveryLeaseRenewal;
  private readonly renewalFailureLogWindowMs: number;
  private readonly installations = new Set<string>();
  private readonly pending = new Set<Promise<void>>();
  private readonly invocations = new Map<string, { installationId: string; promise: Promise<unknown> }>();
  private timer: NodeJS.Timeout | null = null;
  private claiming = false;
  private claimOperation: Promise<number> | null = null;
  private stopped = false;
  private renewals = 0;

  constructor(readonly workerId: string, private readonly deliverCore: (event: PluginEvent) => Promise<string | null>, options: { timeoutMs?: number; renewalIntervalMs?: number; renewLease?: EventDeliveryLeaseRenewal; renewalFailureLogWindowMs?: number } = {}) {
    if (testHandlerTimeoutMs !== undefined && process.env.NODE_ENV !== 'test') throw new Error('Event timeout controls are not permitted outside tests');
    this.timeoutMs = options.timeoutMs ?? testHandlerTimeoutMs ?? EVENT_HANDLER_TIMEOUT_MS;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs >= EVENT_LEASE_SECONDS * 1000) {
      throw new Error('Event handler timeout must be positive and shorter than the lease');
    }
    this.renewalIntervalMs = options.renewalIntervalMs ?? EVENT_LEASE_RENEWAL_INTERVAL_MS;
    if (!Number.isFinite(this.renewalIntervalMs) || this.renewalIntervalMs <= 0 || this.renewalIntervalMs >= EVENT_LEASE_SECONDS * 1000) {
      throw new Error('Event lease renewal interval must be positive and shorter than the lease');
    }
    // The renewal implementation and the log window are test controls: the
    // renewal of a delivery is fenced by its claim token in every
    // environment, and the window of the operator log is a minute.
    if (options.renewLease !== undefined && process.env.NODE_ENV !== 'test') throw new Error('Event renewal overrides are not permitted outside tests');
    if (options.renewalFailureLogWindowMs !== undefined && process.env.NODE_ENV !== 'test') throw new Error('Event renewal log window controls are not permitted outside tests');
    this.renewLease = options.renewLease ?? renewEventDeliveryLease;
    this.renewalFailureLogWindowMs = options.renewalFailureLogWindowMs ?? EVENT_RENEWAL_FAILURE_LOG_WINDOW_MS;
    if (!Number.isFinite(this.renewalFailureLogWindowMs) || this.renewalFailureLogWindowMs <= 0) {
      throw new Error('Event renewal log window must be positive');
    }
  }

  /**
   * The leases that are renewed because their handler is still running.
   *
   * A renewal belongs to an invocation that has not settled yet, so the count
   * falls back to zero once every handler has settled.
   */
  activeRenewals(): number { return this.renewals; }

  isRunning(): boolean { return this.timer !== null; }
  inFlightInstallations(): number { return this.installations.size; }
  unsettled() {
    return [
      ...(this.claimOperation ? [{ kind: 'event-claim', id: this.workerId }] : []),
      ...[...this.invocations].map(([id, item]) => ({ kind: 'event-delivery', id, installationId: item.installationId })),
    ];
  }

  runOnce(): Promise<number> {
    if (this.claiming || this.stopped) return Promise.resolve(0);
    const operation = this.progress.run('event.poll', () => this.claimAndDispatch());
    this.claimOperation = operation;
    void operation.finally(() => {
      if (this.claimOperation === operation) this.claimOperation = null;
    }).catch(() => undefined);
    return operation;
  }

  private async claimAndDispatch(): Promise<number> {
    this.claiming = true;
    try {
      await withOperationStage('event.recover', recoverEventLeases);
      if (process.env.NODE_ENV === 'test' && process.env.JIFFOO_TEST_EVENT_CLAIM_OBSERVE === '1' && process.send) {
        process.send({ kind: 'event-claim-start' });
      }
      const deliveries = await withOperationStage('event.claim', () => claimEventDeliveries(this.workerId, [...this.installations], EVENT_BATCH_SIZE - this.installations.size));
      for (const delivery of deliveries) {
        this.installations.add(delivery.installationId);
        const operation = this.progress.run('event.deliver', () => this.deliver(delivery));
        this.pending.add(operation);
        void operation.finally(() => this.pending.delete(operation)).catch(() => undefined);
      }
      return deliveries.length;
    } finally { this.claiming = false; }
  }

  private async deliver(delivery: EventDelivery): Promise<void> {
    let timeout: NodeJS.Timeout | undefined;
    const invoke = async () => {
      const record = await prisma.eventRecord.findUniqueOrThrow({ where: { id: delivery.eventId } });
      const event: PluginEvent = {
        id: record.id, type: record.type as EventKey, version: 1, aggregateId: record.aggregateId,
        occurredAt: record.occurredAt.toISOString(), attempt: delivery.attempts,
        data: parseEventPayload(record.type as EventKey, record.version, record.data),
      };
      if (delivery.installationId === CORE_EVENT_TARGET) return this.deliverCore(event);
      return deliverInstallationEvent(delivery.installationId, Object.freeze(event), databaseAbort.signal);
    };
    const databaseAbort = new AbortController();
    const invocation = invoke();
    this.invocations.set(delivery.id, { installationId: delivery.installationId, promise: invocation });
    void invocation.finally(() => this.invocations.delete(delivery.id)).catch(() => undefined);
    // A timeout cannot cancel plugin code. Retain its local slot until it actually settles.
    void invocation.finally(() => this.installations.delete(delivery.installationId)).catch(() => undefined);
    // The plugin code can outlive the lease that was taken for it, so the
    // lease is renewed for as long as the invocation is in flight. The
    // recovery therefore never takes a row that this worker is still working
    // on, and the event is not handed to the plugin twice.
    //
    // A failed renewal is only a renewal that did not happen: the delivery
    // keeps its semantics and no extra request is sent. The failure is
    // recorded, because a lease that stops being extended is what makes the
    // recovery hand the event to a second worker.
    let lastRenewalFailureAt = 0;
    const renewal = setInterval(() => {
      void this.renewLease(delivery).catch((error: unknown) => {
        const now = Date.now();
        if (now - lastRenewalFailureAt < this.renewalFailureLogWindowMs) return;
        lastRenewalFailureAt = now;
        console.error(JSON.stringify({
          event: 'event_delivery_lease_renewal_failed',
          deliveryId: delivery.id,
          installationId: delivery.installationId,
          intervalMs: this.renewalIntervalMs,
          reason: error instanceof Error ? error.name : 'unknown',
          message: error instanceof Error ? error.message : String(error),
        }));
      });
    }, this.renewalIntervalMs);
    this.renewals += 1;
    void invocation.finally(() => { clearInterval(renewal); this.renewals -= 1; }).catch(() => undefined);
    try {
      const skipped = await Promise.race([
        invocation,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(() => {
            databaseAbort.abort();
            observeWorkerShutdownForTest('event-timeout', { id: delivery.id, installationId: delivery.installationId });
            reject(new Error(`Event handler timed out after ${this.timeoutMs}ms`));
          }, this.timeoutMs);
        }),
      ]);
      await prisma.$executeRaw`
        UPDATE event_deliveries SET status = ${skipped ? 'SKIPPED' : 'SUCCEEDED'}::"EventDeliveryStatus",
          "skipReason" = ${skipped}, "finishedAt" = statement_timestamp(), "lastError" = NULL,
          "leaseUntil" = NULL, "claimToken" = NULL, "claimedBy" = NULL
        WHERE id = ${delivery.id} AND status = 'RUNNING' AND "claimToken" = ${delivery.claimToken}
      `;
    } catch (error) {
      await prisma.$transaction((tx) => finishFailure(tx, delivery, error instanceof Error ? error.message : String(error)),
        { maxWait: EVENT_TRANSACTION_MAX_WAIT_MS, timeout: EVENT_TRANSACTION_TIMEOUT_MS });
    } finally {
      if (timeout) clearTimeout(timeout);
      observeWorkerShutdownForTest('event-wrapper-settled', { id: delivery.id, installationId: delivery.installationId });
    }
  }

  async start(): Promise<void> {
    if (this.timer) return;
    this.stopped = false;
    await this.runOnce();
    this.timer = setInterval(() => void this.runOnce().catch((error) => console.error('Event delivery poll failed', error)), EVENT_POLL_INTERVAL_MS);
  }

  async drain(): Promise<void> {
    try {
      await this.claimOperation;
      await Promise.all([...this.pending]);
    } finally {
      while (this.invocations.size) await Promise.allSettled([...this.invocations.values()].map(item => item.promise));
    }
  }
  async stop(): Promise<void> {
    this.stopClaiming();
    await this.drain();
  }
  stopClaiming(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
