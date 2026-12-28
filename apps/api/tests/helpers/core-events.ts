import { createWorkerEventDelivery } from '@/worker-events';
import { randomUUID } from 'node:crypto';
import { prisma } from '@/config/database';
import { CORE_EVENT_TARGET } from '@/infra/events/core-subscriptions';
import { EVENT_MAX_ATTEMPTS } from '@/infra/events/delivery';
import { recordCoreDeliveryQueue } from './queue-evidence';
import type { EventKey } from '@jiffoo/shared';

/** Make precisely the fresh delivery this test is about eligible for an immediate poll. */
export async function makeCoreDeliveryDue(type: EventKey, orderId: string): Promise<void> {
  const changed = await prisma.$executeRaw`
    UPDATE public.event_deliveries AS delivery
    SET "nextAttemptAt" = statement_timestamp() - interval '1 second'
    FROM public.event_records AS event
    WHERE delivery."eventId" = event.id AND delivery."installationId" = ${CORE_EVENT_TARGET}
      AND delivery.status = 'PENDING' AND delivery.attempts = 0 AND event.type = ${type}
      AND (event."aggregateId" = ${orderId} OR event.data ->> 'orderId' = ${orderId})
  `;
  if (changed !== 1) throw new Error(`Expected one fresh Core delivery for ${type}; found ${changed}`);
}

async function pollCoreEvents(): Promise<void> {
  const engine = createWorkerEventDelivery(`test-core-${randomUUID()}`);
  try {
    await engine.runOnce();
    await engine.drain();
  } finally {
    await engine.stop();
  }
}

/**
 * Deliver the core domain events that are due to run. The worker performs
 * this in production; tests drive it
 * explicitly so a core side effect is observable right after the request.
 */
export async function deliverCoreEvents(poll: () => Promise<void> = pollCoreEvents): Promise<void> {
  const readQueue = (previous: string[]) => prisma.$queryRaw<Array<{ id: string; status: string; attempts: number; due: boolean }>>`
    SELECT id, status, attempts,
      (status = 'PENDING' AND "nextAttemptAt" <= statement_timestamp() AND attempts < ${EVENT_MAX_ATTEMPTS}) AS due
    FROM public.event_deliveries
    WHERE "installationId" = ${CORE_EVENT_TARGET} AND (
      (status = 'PENDING' AND "nextAttemptAt" <= statement_timestamp() AND attempts < ${EVENT_MAX_ATTEMPTS})
      OR id = ANY(${previous}::text[])
    )
  `;
  let pending = (await readQueue([])).filter(row => row.due);
  while (pending.length) {
    await poll();
    const current = await readQueue(pending.map(row => row.id));
    const byId = new Map(current.map(row => [row.id, row]));
    // Other rows can become due during the poll. Only compare the work that
    // was eligible before it, so a newly due row cannot hide real progress.
    if (!pending.some(({ id, attempts }) => {
      const row = byId.get(id);
      return row && (row.attempts > attempts || row.status !== 'PENDING');
    })) {
      await recordCoreDeliveryQueue('core.delivery.no-progress');
      throw new Error('Core event deliveries made no progress');
    }
    pending = current.filter(row => row.due);
  }
}
