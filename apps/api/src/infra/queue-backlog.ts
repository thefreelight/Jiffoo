import { Prisma } from '@prisma/client';
import { prisma } from '@/config/database';
import { withOperationStage } from './operation-stage';

export const BACKLOG_SAMPLE_SIZE = 1_000;
type QueueSample = { due: number; capped: boolean; oldestDueAgeSeconds: number | null };

// Callers supply a static owner query returning the oldest due ages first.
export async function sampleDueQueue(query: Prisma.Sql): Promise<QueueSample | null> {
  try {
    return await withOperationStage('diagnostics.queue', () => prisma.$transaction(async tx => {
      await tx.$executeRaw`SET LOCAL statement_timeout = '750ms'`;
      const [row] = await tx.$queryRaw<{ seen: number; oldest: number | null }[]>`
        SELECT count(*)::int AS seen, max(age)::double precision AS oldest FROM (${query}) due
      `;
      return { due: Math.min(row.seen, BACKLOG_SAMPLE_SIZE), capped: row.seen > BACKLOG_SAMPLE_SIZE, oldestDueAgeSeconds: row.oldest };
    }, { maxWait: 500, timeout: 1_500 }));
  } catch {
    return null;
  }
}
