import { createWorkerEventDelivery } from '@/worker-events';
import { randomUUID } from 'node:crypto';
import { prisma } from '@/config/database';
import { CORE_EVENT_TARGET } from '@/infra/events/core-subscriptions';

/**
 * Deliver the core domain events that the outbox recorded but has not
 * processed yet. The worker performs this in production; tests drive it
 * explicitly so a core side effect is observable right after the request.
 */
export async function deliverCoreEvents(): Promise<void> {
  const countPending = () => prisma.eventDelivery.count({
    where: { installationId: CORE_EVENT_TARGET, status: { in: ['PENDING', 'RUNNING'] } },
  });
  let pending = await countPending();
  while (pending > 0) {
    const engine = createWorkerEventDelivery(`test-core-${randomUUID()}`);
    try {
      await engine.runOnce();
      await engine.drain();
    } finally {
      await engine.stop();
    }
    const remaining = await countPending();
    if (remaining >= pending) throw new Error('Core event deliveries made no progress');
    pending = remaining;
  }
}
