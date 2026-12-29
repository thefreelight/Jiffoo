import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import {
  CORE_MIGRATION_LOCK, assertCorePrefix, coreHistorySql, executeCoreMigrations,
  historyTableSql, readCoreMigrations,
} from '../release/core-migrations.mjs';

const require = createRequire(resolve('package.json'));
const { Client } = require('pg');
const { validateCoreMigrationSql } = require('../../packages/shared/dist/shared/src/core-migration-sql.js');
const client = new Client({ connectionString: process.env.DATABASE_URL });
const sources = readCoreMigrations('prisma/migrations');
const fail = message => { throw new Error(`First-install database initialization refused: ${message}. B16 owns database updates; no migration was applied to this existing database.`); };
try {
  await client.connect();
  await client.query('SELECT pg_advisory_lock($1)', [CORE_MIGRATION_LOCK]);
  const { rows: tables } = await client.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public'");
  if (tables.length) {
    if (!tables.some(row => row.tablename === '_prisma_migrations')) fail('existing schema has no migration history');
    const { rows: history } = await client.query(coreHistorySql);
    try { assertCorePrefix(history, sources, true); }
    catch { fail('pending, extra, changed or failed migrations'); }
  } else {
    const { rows: objects } = await client.query("SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public', 'information_schema') AND nspname NOT LIKE 'pg_%' UNION ALL SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace UNION ALL SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace UNION ALL SELECT 1 FROM pg_type WHERE typnamespace = 'public'::regnamespace");
    if (objects.length) fail('database is not empty');
    for (const { sql } of sources) validateCoreMigrationSql(sql);
    await client.query(historyTableSql);
    await executeCoreMigrations(client, sources, [], validateCoreMigrationSql, async event => {
      if (event.status === 'committed') console.info(`Applied first-install migration ${event.name}`);
    });
  }
  const check = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'diff', '--from-url', process.env.DATABASE_URL, '--to-schema-datamodel', 'prisma/schema', '--exit-code'], { encoding: 'utf8' });
  if (check.status !== 0) fail(`schema drift detected (${check.stdout || check.stderr || check.error?.message})`);
  console.info('First-install database ready; migration history and schema match.');
} finally { await client.end(); }
