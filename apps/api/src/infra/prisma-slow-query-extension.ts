/**
 * Prisma Slow Query Extension (R5.5)
 *
 * Uses Prisma client extension to measure query duration.
 * Queries exceeding SLOW_QUERY_MS (default 500ms) are logged as structured warnings.
 *
 * Rate limiting: same model logs at most 10 per minute to prevent log flooding.
 */

import { Prisma } from '@prisma/client';
import { winstonLogger } from '@/core/logger/unified-logger';
import { getTraceId } from '@/core/logger/trace-context';
import { currentOperationStage } from './operation-stage';
import { performance } from 'node:perf_hooks';

const SLOW_QUERY_MS = parseInt(process.env.SLOW_QUERY_MS || '500', 10);
const MAX_LOGS_PER_MINUTE = 10;

// Rate limiter: model → timestamps of recent logs
const recentLogs = new Map<string, number[]>();
let lastCleanupAt = 0;

/**
 * Check if we should log a slow query for this model (rate limited).
 */
function shouldLog(model: string): boolean {
  const now = Date.now();
  const cutoff = now - 60_000; // 1 minute ago
  if (now - lastCleanupAt >= 60_000) {
    for (const [key, timestamps] of recentLogs) {
      const active = timestamps.filter((timestamp) => timestamp > cutoff);
      if (active.length) recentLogs.set(key, active);
      else recentLogs.delete(key);
    }
    lastCleanupAt = now;
  }

  const recent = (recentLogs.get(model) || []).filter((t) => t > cutoff);
  if (recent.length >= MAX_LOGS_PER_MINUTE) {
    return false;
  }
  recent.push(now);
  recentLogs.set(model, recent);
  return true;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Prisma.PrismaClientKnownRequestError && /^P\d{4}$/.test(error.code) ? error.code : undefined;
}

export async function observeTransactionEntry<T>(run: (entered: () => void) => Promise<T>): Promise<T> {
  const start = performance.now();
  let entryMs: number | undefined;
  let code: string | undefined;
  try {
    return await run(() => { entryMs = performance.now() - start; });
  } catch (error) {
    code = errorCode(error);
    throw error;
  } finally {
    const durationMs = Math.round(entryMs ?? performance.now() - start);
    const stage = currentOperationStage() ?? 'unattributed';
    if ((durationMs >= SLOW_QUERY_MS || code === 'P2024') && shouldLog(`entry:${stage}`)) {
      winstonLogger.warn('Database transaction entry delayed', {
        stage, durationMs, timing: 'prisma_transaction_entry_wall', entered: entryMs !== undefined,
        poolTimeout: code === 'P2024', code,
      });
    }
  }
}

/**
 * Prisma client extension that measures query duration and logs slow queries.
 *
 * Usage:
 *   const prisma = new PrismaClient().$extends(slowQueryExtension);
 */
export const slowQueryExtension = Prisma.defineExtension((client) => {
  return client.$extends({
    query: {
      async $allOperations({ args, operation, model, query }) {
        const startTime = performance.now();
        const modelName = model || 'unknown';
        const stage = currentOperationStage() ?? 'unattributed';
        const group = `${stage}:${modelName}:${operation}`;

        try {
          const result = await query(args);
          const durationMs = Math.round(performance.now() - startTime);

          if (durationMs >= SLOW_QUERY_MS) {
            if (shouldLog(group)) {
              winstonLogger.warn('Slow query detected', {
                component: 'SlowQueryExtension',
                model: modelName,
                operation,
                stage,
                requestId: getTraceId(),
                timing: 'prisma_operation_wall',
                durationMs,
                thresholdMs: SLOW_QUERY_MS,
              });
            }
          }

          return result;
        } catch (error) {
          const durationMs = Math.round(performance.now() - startTime);
          const code = errorCode(error);

          // Log slow queries that also failed
          if ((durationMs >= SLOW_QUERY_MS || code === 'P2024') && shouldLog(group)) {
            winstonLogger.warn('Slow query failed', {
              component: 'SlowQueryExtension',
              model: modelName,
              operation,
              stage,
              requestId: getTraceId(),
              timing: 'prisma_operation_wall',
              poolTimeout: code === 'P2024',
              durationMs,
              thresholdMs: SLOW_QUERY_MS,
              code,
            });
          }

          throw error;
        }
      },
    },
  });
});
