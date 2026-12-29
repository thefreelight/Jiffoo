/**
 * Database Helper for Tests
 * 
 * Provides utilities for:
 * - Setting up test database
 * - Cleaning up data between tests
 * - Managing database connections
 */

import { PrismaClient } from '@prisma/client';
import { validateDatabaseUrl, assertCurrentDatabase } from '../../src/config/test-lane';

// Create a dedicated Prisma client for tests
let prisma: PrismaClient | null = null;

function resolveTestDatabaseUrl(): string {
  const databaseUrl = process.env.DATABASE_URL_TEST;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL_TEST is required for tests.');
  }

  validateDatabaseUrl(databaseUrl);

  return databaseUrl;
}

/**
 * Get the test Prisma client (singleton)
 */
export function getTestPrisma(): PrismaClient {
  if (!prisma) {
    const databaseUrl = resolveTestDatabaseUrl();
    
    prisma = new PrismaClient({
      log: process.env.DEBUG_PRISMA === 'true' ? ['query', 'info', 'warn', 'error'] : ['error'],
      datasources: {
        db: {
          url: databaseUrl,
        },
      },
    });
  }
  return prisma;
}

/**
 * Setup test database
 * Called once before all tests run
 */
export async function setupTestDatabase(): Promise<void> {
  const client = getTestPrisma();
  
  try {
    // Verify database connection
    await client.$connect();
    console.log('✅ Test database connected');
    
    // Optionally run migrations in test mode
    // await runMigrations();
  } catch (error: any) {
    console.error('❌ Failed to connect to test database:', error);
    throw error;
  }
}

async function assertCommerceFixtureDatabase(client: PrismaClient) {
  resolveTestDatabaseUrl();
  if (process.env.NODE_ENV !== 'test') throw new Error('Commerce fixture cleanup requires test mode');
  const [{ name, system }] = await client.$queryRaw<[{ name: string; system: string }]>`
    SELECT current_database() AS name, system_identifier::text AS system FROM pg_control_system()`;
  assertCurrentDatabase(name);
  if (process.env.VERIFY_POSTGRES_SYSTEM_ID && process.env.VERIFY_POSTGRES_SYSTEM_ID !== system) throw new Error('Commerce fixture database identity does not match');
}

export async function truncateOrderFixtures(): Promise<void> {
  const client = getTestPrisma();
  await assertCommerceFixtureDatabase(client);
  await client.$executeRaw`TRUNCATE TABLE public.orders CASCADE`;
}

/**
 * Cleanup all data from database
 * Use with caution - deletes all data
 */
export async function cleanupDatabase(): Promise<void> {
  const client = getTestPrisma();
  assertCurrentDatabase((await client.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`)[0]?.name);
  
  // The serial API suites own this test outbox for the duration of one file.
  // Events have no FK to their commerce aggregates, so deleting orders and
  // payments does not keep an earlier file's deliveries out of the next poll.
  await client.$transaction([
    client.eventDelivery.deleteMany(),
    client.eventRecord.deleteMany(),
  ]);

  // Commerce facts are append-only. The serial file owns the fixture data;
  // truncation clears the related facts without weakening runtime guards.
  await truncateOrderFixtures();

  try {
    // Delete in correct order to avoid foreign key constraints
    await client.pluginPageSession.deleteMany({});
    await client.promotion.deleteMany({});
    await client.paymentProviderBinding.deleteMany({});
    await client.paymentProviderAccount.deleteMany({});
    // Order: dependent tables first, then parent tables
    const tablesToClean = [
      'AdminAuditEvent',
      'CheckoutQuote',
      'PluginPurchaseOrigin',
      'CartItem',
      'Cart',
      'CheckoutGuestPrincipal',
      'ProductTranslation',
      'Product',
      'User',
      // Add other tables as needed
    ];

    for (const table of tablesToClean) {
      try {
        // @ts-ignore - Dynamic table access
        if (client[table.charAt(0).toLowerCase() + table.slice(1)]) {
          // @ts-ignore
          await client[table.charAt(0).toLowerCase() + table.slice(1)].deleteMany({});
        }
      } catch (e) {
        // Table might not exist or be empty, ignore
      }
    }
    
    console.log('✅ Test database cleaned');
  } catch (error) {
    console.error('⚠️ Error cleaning database:', error);
  }
}

/**
 * Clean specific tables
 */
export async function cleanTables(...tables: string[]): Promise<void> {
  const client = getTestPrisma();
  assertCurrentDatabase((await client.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`)[0]?.name);
  
  for (const table of tables) {
    try {
      const modelName = table.charAt(0).toLowerCase() + table.slice(1);
      // @ts-ignore - Dynamic table access
      if (client[modelName]) {
        // @ts-ignore
        await client[modelName].deleteMany({});
      }
    } catch (e) {
      // Ignore errors
    }
  }
}

/**
 * Disconnect from database
 */
export async function disconnectDatabase(): Promise<void> {
  if (prisma) {
    await prisma.$disconnect();
    prisma = null;
    console.log('✅ Test database disconnected');
  }
}

/**
 * Transaction wrapper for test isolation
 * Wraps test in a transaction that gets rolled back after test
 * 
 * Usage:
 * ```typescript
 * it('should do something', async () => {
 *   await withTransaction(async (tx) => {
 *     // Use tx instead of prisma
 *     await tx.user.create({ ... });
 *     // Transaction will be rolled back after test
 *   });
 * });
 * ```
 */
export async function withTransaction<T>(
  callback: (tx: PrismaClient) => Promise<T>
): Promise<T> {
  const client = getTestPrisma();
  
  // Note: Prisma doesn't support manual transaction rollback easily
  // This is a simplified version - for true isolation, consider using
  // nested transactions or database-level savepoints
  
  // On error the transaction rolls back automatically and the error propagates.
  return client.$transaction(async (tx) => {
    return callback(tx as unknown as PrismaClient);
  });
}

/**
 * Reset database to clean state
 * More aggressive than cleanupDatabase - truncates tables
 */
export async function resetDatabase(): Promise<void> {
  const client = getTestPrisma();
  assertCurrentDatabase((await client.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`)[0]?.name);
  
  try {
    // Use raw SQL for faster truncation (PostgreSQL)
    await client.$executeRaw`
      DO $$ 
      DECLARE 
        r RECORD;
      BEGIN
        FOR r IN (SELECT tablename FROM pg_tables WHERE schemaname = 'public') LOOP
          EXECUTE 'TRUNCATE TABLE ' || quote_ident(r.tablename) || ' CASCADE';
        END LOOP;
      END $$;
    `;
    console.log('✅ Test database reset');
  } catch (error) {
    // Fallback to deleteMany if raw SQL fails
    await cleanupDatabase();
  }
}

// Re-export prisma for direct use in tests
export { prisma };
