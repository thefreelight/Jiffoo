import { createWorkerEventDelivery } from '@/worker-events';
import { randomUUID } from 'node:crypto';
import { prisma } from '@/config/database';
import { CORE_EVENT_TARGET } from '@/infra/events/core-subscriptions';
import { EVENT_MAX_ATTEMPTS } from '@/infra/events/delivery';
import { recordCoreDeliveryQueue } from './queue-evidence';

/**
 * Deliver the core domain events that are due to run. The worker performs
 * this in production; tests drive it
 * explicitly so a core side effect is observable right after the request.
 */
export async function deliverCoreEvents(): Promise<void> {
  const countDue = async () => {
    const [row] = await prisma.$queryRaw<Array<{ total: bigint }>>`
      SELECT count(*) AS total FROM public.event_deliveries
      WHERE "installationId" = ${CORE_EVENT_TARGET}
        AND status = 'PENDING' AND "nextAttemptAt" <= statement_timestamp()
        AND attempts < ${EVENT_MAX_ATTEMPTS}
    `;
    return row.total;
  };
  let pending = await countDue();
  while (pending > 0) {
    const engine = createWorkerEventDelivery(`test-core-${randomUUID()}`);
    try {
      await engine.runOnce();
      await engine.drain();
    } finally {
      await engine.stop();
    }
    const remaining = await countDue();
    if (remaining >= pending) {
      await recordCoreDeliveryQueue('core.delivery.no-progress');
      throw new Error('Core event deliveries made no progress');
    }
    pending = remaining;
  }
}
