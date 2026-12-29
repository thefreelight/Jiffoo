import { laneConfig, validateDatabaseUrl } from '../../src/config/test-lane';
import { expect, it } from 'vitest';
import { Client } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { validateCoreMigrationSql } from '../../../../packages/shared/src/core-migration-sql';
import { getTestPrisma } from '../helpers/db';
import { restoreHistoricalOrder } from '../helpers/numbered-order';

const MIGRATION_NAME = '20261028031500_data_reliability_indexes';

/**
 * The business indexes that Prisma cannot express. They are partial or expression
 * indexes, so the schema engine skips them and they only exist in the migration
 * history. They must survive a data reliability migration.
 */
const RAW_ONLY_BUSINESS_INDEXES = [
  'payment_ledger_one_accepted_capture_per_order',
  'payment_ledger_succeeded_refund_required_idx',
  'plugin_tasks_due_partial_idx',
  'plugin_tasks_lease_partial_idx',
  'product_variants_skucode_lower_key',
  'product_variants_skuCode_trgm_idx',
  'products_description_trgm_idx',
  'products_name_trgm_idx',
  'products_spuCode_trgm_idx',
  'products_spucode_lower_key',
  'orders_orderNumber_trgm_idx',
  'orders_id_trgm_idx',
  'refund_ledger_single_success',
  'customer_addresses_one_explicit_default',
  'users_email_trgm_idx',
  'users_username_trgm_idx',
];

/**
 * The indexes the data reliability migration adds.
 *
 * The staff audit log index constrains the raw "actorUserId" column, so the audit
 * read has to filter that column and not the projected `COALESCE("actorUserId",
 * 'system')` expression.
 */
const NEW_INDEXES = [
  'admin_audit_events_action_createdAt_idx',
  'admin_audit_events_actorId_idx',
  'admin_staff_audit_logs_actorUserId_createdAt_idx',
  'categories_sortOrder_id_idx',
  'notifications_resentFromId_createdAt_idx',
  'order_items_productId_idx',
  'orders_orderNumber_trgm_idx',
  'orders_paymentStatus_status_createdAt_idx',
  'orders_status_createdAt_idx',
  'orders_totalAmount_id_idx',
  'orders_purchasePrincipalKey_idempotencyKey_key',
  'payment_ledger_succeeded_refund_required_idx',
  'payments_orderId_createdAt_idx',
  'payments_status_reviewResolution_idx',
  'plugin_installations_instanceKey_enabled_deletedAt_idx',
  'plugin_installs_installedAt_idx',
  'plugin_migration_operations_slug_phase_idx',
  'plugin_page_sessions_principalId_idx',
  'product_variants_salePrice_idx',
  'product_variants_skuCode_trgm_idx',
  'product_variants_sortOrder_id_idx',
  'product_variants_stock_idx',
  'products_createdAt_id_idx',
  'products_description_trgm_idx',
  'products_name_id_idx',
  'products_name_trgm_idx',
  'products_spuCode_trgm_idx',
  'products_updatedAt_id_idx',
  'shipments_orderId_shippedAt_idx',
  'users_email_trgm_idx',
  'users_isActive_idx',
  'users_username_trgm_idx',
];

/**
 * The single column indexes the data reliability migration drops. Their composite
 * replacements carry the same leading column, so a filter on that column alone is
 * still served and the single column index is only write cost.
 */
const DROPPED_INDEXES = [
  'notifications_resentFromId_idx',
  'orders_idempotencyKey_key',
  'orders_paymentStatus_idx',
  'orders_status_idx',
];

/**
 * The check constraints the data reliability migration adds. The storage quota
 * accounting carries the same rule since the plugin private storage migration,
 * so its existing constraint is asserted instead of a duplicate.
 *
 * The negative stock and the negative order amount are rejected by the
 * application before they reach the database: the inventory package applies a
 * lower bound to a stock adjustment and the order placement package checks the
 * amounts it takes from the plugin contracts. The constraints are the backstop
 * for a write that bypasses those packages, so the test asserts that they
 * exist and not that the database rejects a reachable write.
 *
 * The `columns` of a constraint are every column its rule covers, and
 * `definition` is the whole rule as the migration states it. A constraint that
 * covers fewer columns than it should is a weaker backstop, so the definition
 * is compared as a whole and not only by name.
 */
const NEW_CHECK_CONSTRAINTS = [
  {
    table: 'auth_tokens',
    name: 'auth_tokens_attempts_nonnegative',
    columns: ['attempts'],
    definition: 'attempts >= 0',
  },
  {
    table: 'orders',
    name: 'orders_amounts_nonnegative',
    columns: ['totalAmount', 'subtotalAmount', 'shippingAmount', 'taxAmount'],
    definition: 'totalAmount >= 0 AND subtotalAmount >= 0 AND shippingAmount >= 0 AND taxAmount >= 0',
  },
  {
    table: 'plugin_storage_quotas',
    name: 'plugin_storage_quotas_nonnegative',
    columns: ['reservedBytes', 'usedBytes'],
    definition: 'reservedBytes >= 0 AND usedBytes >= 0',
  },
  {
    table: 'product_variants',
    name: 'product_variants_stock_nonnegative',
    columns: ['stock'],
    definition: 'stock >= 0',
  },
];

async function connect(): Promise<Client> {
  expect(validateDatabaseUrl(process.env.DATABASE_URL_TEST!).pathname).toBe('/' + laneConfig().databaseName);
  const client = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await client.connect();
  return client;
}

/**
 * The rule of a check constraint as PostgreSQL prints it, reduced to its
 * content: the identifiers, the operators and the literals. The parentheses and
 * the literal casts are a rendering detail of the deparser, so they are dropped
 * from both sides of the comparison.
 */
function canonicalCheckDefinition(definition: string): string {
  return definition
    .replace(
      /::(?:smallint|integer|int|bigint|numeric|decimal|real|double\s+precision)(?:\s*\(\s*\d+(?:\s*,\s*\d+)?\s*\))?/gi,
      '',
    )
    .replace(/\b0\.0+\b/g, '0')
    .replace(/["'`\s()]/g, '')
    .toLowerCase();
}

/** The indexed columns of one index, in index order. */
async function indexColumns(client: Client, name: string): Promise<string[]> {
  const rows = (await client.query(
    `SELECT pg_get_indexdef(i.indexrelid, k, true) AS column
       FROM pg_index i
       JOIN pg_class c ON c.oid = i.indexrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN generate_series(1, i.indnkeyatts) AS k ON true
      WHERE n.nspname = 'public' AND c.relname = $1
      ORDER BY k`,
    [name],
  )).rows;
  return rows.map(row => row.column);
}

it('keeps the raw-only business indexes that the schema engine cannot express', async () => {
  const client = await connect();
  try {
    const rows = (await client.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
      [RAW_ONLY_BUSINESS_INDEXES],
    )).rows.map(row => row.indexname);
    expect([...rows].sort()).toEqual([...RAW_ONLY_BUSINESS_INDEXES].sort());
    const legacy = await client.query(`SELECT to_regclass('public.refunds_one_completed_per_capture') AS name`);
    expect(legacy.rows[0]?.name).toBeNull();
  } finally {
    await client.end();
  }
});

it('creates every index of the data reliability migration', async () => {
  const client = await connect();
  try {
    const rows = (await client.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
      [NEW_INDEXES],
    )).rows.map(row => row.indexname);
    expect([...rows].sort()).toEqual([...NEW_INDEXES].sort());
    const scoped = (await client.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'orders_purchasePrincipalKey_idempotencyKey_key'`,
    )).rows[0]?.indexdef ?? '';
    expect(scoped).toContain('UNIQUE');
    expect(scoped).toContain('"purchasePrincipalKey"');
    expect(scoped).toContain('"idempotencyKey"');
    const productSort = await indexColumns(client, 'products_createdAt_id_idx');
    expect(productSort).toEqual(['"createdAt"', 'id']);
    const spuSearch = await indexColumns(client, 'products_spuCode_trgm_idx');
    expect(spuSearch).toEqual(['"spuCode"']);
    const spuDefinition = (await client.query(
      `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'products_spuCode_trgm_idx'`,
    )).rows[0]?.indexdef ?? '';
    expect(spuDefinition).toContain('gin');
    expect(spuDefinition).toContain('gin_trgm_ops');
  } finally {
    await client.end();
  }
});

it('installs the trigram extension the search indexes need', async () => {
  const client = await connect();
  try {
    const rows = (await client.query(
      `SELECT extname FROM pg_extension WHERE extname = 'pg_trgm'`,
    )).rows.map(row => row.extname);
    expect(rows).toEqual(['pg_trgm']);
  } finally {
    await client.end();
  }
});

it('drops the single column indexes that a composite index replaces', async () => {
  const client = await connect();
  try {
    const rows = (await client.query(
      `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
      [DROPPED_INDEXES],
    )).rows.map(row => row.indexname);
    expect(rows).toEqual([]);
  } finally {
    await client.end();
  }
});

it('creates every check constraint of the data reliability migration', async () => {
  const client = await connect();
  try {
    const rows = (await client.query(
      `SELECT c.relname AS table, con.conname AS name, pg_get_constraintdef(con.oid) AS definition
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND con.contype = 'c' AND con.conname = ANY($1::text[])`,
      [NEW_CHECK_CONSTRAINTS.map(constraint => constraint.name)],
    )).rows;
    expect(rows.map(row => row.name).sort()).toEqual([...NEW_CHECK_CONSTRAINTS].map(c => c.name).sort());
    for (const constraint of NEW_CHECK_CONSTRAINTS) {
      const row = rows.find(candidate => candidate.name === constraint.name)!;
      expect(row.table).toBe(constraint.table);
      for (const column of constraint.columns) {
        expect(row.definition).toContain(column);
      }
      expect(canonicalCheckDefinition(row.definition)).toBe(
        'check' + canonicalCheckDefinition(constraint.definition),
      );
    }
  } finally {
    await client.end();
  }
});

it('scopes the order idempotency key to its customer', async () => {
  const client = await connect();
  const suffix = randomUUID().replaceAll('-', '');
  const firstUserId = `schema_user_a_${suffix}`;
  const secondUserId = `schema_user_b_${suffix}`;
  const key = `schema-key-${suffix}`;
  const insertUser = (id: string) =>
    client.query(
      `INSERT INTO users (id, email, username, password, "updatedAt") VALUES ($1, $2, $3, 'not-a-hash', now())`,
      [id, `${id}@example.test`, id],
    );
  const insertOrder = (id: string, userId: string) => restoreHistoricalOrder(getTestPrisma(), { data: {
    id, userId, orderNumber: `SCHEMA-${id}`, subtotalAmount: 0, totalAmount: 0, idempotencyKey: key, purchasePrincipalKey: `ACCOUNT:${userId}`,
  } });
  try {
    await insertUser(firstUserId);
    await insertUser(secondUserId);
    await insertOrder('schema-order-a', firstUserId);
    await insertOrder('schema-order-b', secondUserId);
    const shared = (await client.query(
      `SELECT "userId" FROM orders WHERE "idempotencyKey" = $1`,
      [key],
    )).rows.map(row => row.userId);
    expect([...shared].sort()).toEqual([firstUserId, secondUserId].sort());
    await expect(insertOrder('schema-order-c', firstUserId)).rejects.toMatchObject({ code: 'P2002' });
  } finally {
    await client.query(`DELETE FROM orders WHERE "idempotencyKey" = $1`, [key]).catch(() => undefined);
    await client.query(`DELETE FROM users WHERE id = ANY($1::text[])`, [[firstUserId, secondUserId]]).catch(() => undefined);
    await client.end();
  }
});

it('rejects a negative auth token attempt count at the database', async () => {
  // The application only ever increments the attempt counter, so this constraint is a
  // backstop that no reachable write can trip.
  const client = await connect();
  const suffix = randomUUID().replaceAll('-', '');
  const userId = `schema_attempt_user_${suffix}`;
  try {
    await client.query(
      `INSERT INTO users (id, email, username, password, "updatedAt") VALUES ($1, $2, $3, 'not-a-hash', now())`,
      [userId, `${userId}@example.test`, userId],
    );
    await expect(client.query(
      `INSERT INTO auth_tokens (id, "userId", purpose, "tokenHash", attempts, "expiresAt")
       VALUES ($1, $2, 'EMAIL_VERIFICATION', $3, -1, now() + interval '1 hour')`,
      [`schema_attempt_token_${suffix}`, userId, `hash-${suffix}`],
    )).rejects.toMatchObject({ code: '23514' });
  } finally {
    await client.query(`DELETE FROM auth_tokens WHERE id = $1`, [`schema_attempt_token_${suffix}`]).catch(() => undefined);
    await client.query(`DELETE FROM users WHERE id = $1`, [userId]).catch(() => undefined);
    await client.end();
  }
});

it('serves the admin order search with a trigram index on the order id', async () => {
  // The admin order search matches the id of the order with a substring
  // predicate, which no btree index can serve.
  const client = await connect();
  try {
    const rows = (await client.query(
      `SELECT indexname, tablename, indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND indexname = 'orders_id_trgm_idx'`,
    )).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].tablename).toBe('orders');
    // PostgreSQL renders the definition with the unquoted lower case column,
    // because `id` needs no quoting: the creating statement quotes it, the
    // stored definition does not. The shape of the definition is what proves
    // the index: a GIN index on the column `id` with the trigram operator
    // class, partial on `id IS NOT NULL`.
    expect(rows[0].indexdef).toMatch(
      /^CREATE INDEX orders_id_trgm_idx ON (public\.)?orders USING gin \(id gin_trgm_ops\) WHERE \(id IS NOT NULL\)$/,
    );
  } finally {
    await client.end();
  }
});

it('keeps the data reliability migration transaction safe', () => {
  const sql = readFileSync(`prisma/migrations/${MIGRATION_NAME}/migration.sql`, 'utf8');
  expect(() => validateCoreMigrationSql(sql)).not.toThrow();
  expect(validateCoreMigrationSql(sql).wrapperStripped).toBe(false);
  // The executor owns the transaction, so the migration must not open one itself.
  expect(sql).not.toMatch(/^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|ABORT)\b/im);
  // `CREATE INDEX CONCURRENTLY` cannot run inside the transaction of the executor.
  expect(sql).not.toMatch(/CONCURRENTLY/i);
});
