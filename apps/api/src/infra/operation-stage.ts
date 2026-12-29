import { AsyncLocalStorage } from 'node:async_hooks';
import { performance } from 'node:perf_hooks';

export type OperationStage =
  | 'event.poll' | 'event.recover' | 'event.claim' | 'event.claim.prepare' | 'event.deliver'
  | 'event.cleanup' | 'event.cleanup.deliveries' | 'event.cleanup.records'
  | 'plugin_task.poll' | 'plugin_task.recover' | 'plugin_task.scan' | 'plugin_task.claim' | 'plugin_task.execute'
  | 'notification.batch' | 'notification.claim' | 'notification.recover'
  | 'payment.round' | 'payment.claim' | 'payment.admission' | 'payment.provider' | 'payment.settle' | 'payment.release' | 'payment.refunds'
  | 'worker.private_files' | 'worker.unpaid_orders' | 'worker.heartbeat' | 'worker.heartbeat_cleanup'
  | 'diagnostics.queue';

const stages = new AsyncLocalStorage<OperationStage>();

export const currentOperationStage = () => stages.getStore();
export function withOperationStage<T>(stage: OperationStage, work: () => T): T {
  return stages.run(stage, work);
}

export function createWorkerProgress() {
  const progress = new Map<OperationStage, { inFlight: number; completed: number; failed: number; lastCompletedAt: string | null; lastSuccessAt: string | null; lastDurationMs: number | null }>();
  return {
    snapshot: () => Object.fromEntries(progress),
    async run<T>(stage: OperationStage, work: () => Promise<T>): Promise<T> {
      const entry = progress.get(stage) ?? { inFlight: 0, completed: 0, failed: 0, lastCompletedAt: null, lastSuccessAt: null, lastDurationMs: null };
      progress.set(stage, entry);
      entry.inFlight++;
      const started = performance.now();
      try {
        const result = await withOperationStage(stage, work);
        entry.lastSuccessAt = new Date().toISOString();
        return result;
      } catch (error) {
        entry.failed++;
        throw error;
      } finally {
        entry.inFlight--;
        entry.completed++;
        entry.lastCompletedAt = new Date().toISOString();
        entry.lastDurationMs = Math.round(performance.now() - started);
      }
    },
  };
}
