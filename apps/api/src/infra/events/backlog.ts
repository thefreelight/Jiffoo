import { Prisma } from '@prisma/client';
import { BACKLOG_SAMPLE_SIZE, sampleDueQueue } from '@/infra/queue-backlog';

export const eventDeliveryBacklog = () => sampleDueQueue(Prisma.sql`
  SELECT extract(epoch FROM statement_timestamp() - "nextAttemptAt") AS age
  FROM public.event_deliveries
  WHERE status = 'PENDING' AND "nextAttemptAt" <= statement_timestamp() AND attempts < 8
  ORDER BY "nextAttemptAt", id LIMIT ${BACKLOG_SAMPLE_SIZE + 1}
`);
