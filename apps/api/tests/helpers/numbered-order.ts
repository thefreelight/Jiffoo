import { Prisma } from '@prisma/client';
import { allocateOrderNumber } from '../../src/core/order/number';
import { assertCurrentDatabase, validateDatabaseUrl } from '../../src/config/test-lane';

async function assertHistoricalFixtureTarget(tx: any) {
  if (process.env.NODE_ENV !== 'test' || !process.env.DATABASE_URL_TEST) throw new Error('Historical fixtures require a verification database');
  validateDatabaseUrl(process.env.DATABASE_URL_TEST);
  const [{ name, system }] = await tx.$queryRaw`SELECT current_database() AS name, system_identifier::text AS system FROM pg_control_system()`;
  assertCurrentDatabase(name);
  if (process.env.VERIFY_POSTGRES_SYSTEM_ID && process.env.VERIFY_POSTGRES_SYSTEM_ID !== system) throw new Error('Historical fixture database identity does not match');
}

async function insertHistoricalOrder(tx: any, args: any) {
  const fields = new Set<string>(Object.values(Prisma.OrderScalarFieldEnum));
  if (args.data.advancedOrderVersion != null || Object.keys(args.data).some(key => !fields.has(key))) throw new Error('Use the purchase pipeline for advanced order fixtures');
  // Restore one pre-migration order in the test transaction. The transaction
  // returns to origin mode before exercising any commerce operation.
  await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
  const order = await tx.order.create(args);
  await tx.$executeRaw`SET LOCAL session_replication_role = origin`;
  return order;
}

export async function restoreHistoricalOrderInTransaction(tx: Prisma.TransactionClient, args: Prisma.OrderCreateArgs) {
  await assertHistoricalFixtureTarget(tx);
  return insertHistoricalOrder(tx, args);
}

export async function restoreHistoricalOrder(client: any, args: any) {
  return client.$transaction(async (tx: any) => {
    await assertHistoricalFixtureTarget(tx);
    return insertHistoricalOrder(tx, args);
  }, { maxWait: 30_000, timeout: 30_000 });
}

export async function createNumberedOrder(client: any, args: any) {
  return client.$transaction(async (tx: any) => {
    await assertHistoricalFixtureTarget(tx);
    return insertHistoricalOrder(tx, { ...args,
      data: { ...args.data, ...await allocateOrderNumber(tx, args.data.createdAt ? new Date(args.data.createdAt) : undefined) },
    });
  });
}

export async function createNumberedOrders(client: any, args: any) {
  return client.$transaction(async (tx: any) => {
    await assertHistoricalFixtureTarget(tx);
    for (const data of args.data) await insertHistoricalOrder(tx, { data: { ...data, ...await allocateOrderNumber(tx, data.createdAt ? new Date(data.createdAt) : undefined) } });
    return { count: args.data.length };
  }, { maxWait: 30_000, timeout: 60_000 });
}
