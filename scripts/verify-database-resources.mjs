import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const migrationRoot = 'apps/api/prisma/migrations';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function git(args, input) {
  const result = spawnSync('git', args, { input, maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) throw new Error('Cannot read the committed migration bytes.');
  return result.stdout;
}

export function assertMigrationFiles() {
  const committed = git(['ls-tree', '-r', '--name-only', 'HEAD', migrationRoot]).toString()
    .split(/\r?\n/).filter(path => path.endsWith('/migration.sql'));
  const source = git(['cat-file', '--batch'], committed.map(path => `HEAD:${path}\n`).join(''));
  const expected = new Map();
  let offset = 0;
  for (const path of committed) {
    const end = source.indexOf(10, offset);
    const header = /^[a-f0-9]+ blob (\d+)$/.exec(source.subarray(offset, end).toString());
    if (!header) throw new Error(`Cannot read committed migration: ${path}`);
    const size = Number(header[1]);
    expected.set(path, sha256(source.subarray(end + 1, end + 1 + size)));
    offset = end + size + 2;
  }
  const manifest = new Map();
  for (const entry of readdirSync(migrationRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const path = `${migrationRoot}/${entry.name}/migration.sql`;
    const bytes = readFileSync(path);
    const checksum = sha256(bytes);
    if (bytes.includes(13) || bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])) ||
      (expected.has(path) && expected.get(path) !== checksum)) {
      throw new Error(`Migration bytes differ from the LF baseline: ${path}`);
    }
    expected.delete(path);
    manifest.set(entry.name, checksum);
  }
  if (expected.size) throw new Error(`Missing committed migrations: ${[...expected.keys()].join(', ')}`);
  if (!manifest.size) throw new Error('Migration manifest is empty.');
  return manifest;
}

export function reserveVerificationPorts(databaseUrl, redisUrl) {
  const targets = [
    ['postgres', new URL(databaseUrl).port || '5432'],
    ['redis', new URL(redisUrl).port || '6379'],
  ];
  const held = [];
  const release = () => {
    const failures = [];
    for (const { path, fd } of held.splice(0).reverse()) {
      try { closeSync(fd); } catch (error) { failures.push(error); }
      try { unlinkSync(path); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, 'Verification port reservation cleanup failed');
  };
  try {
    for (const [service, port] of targets) {
      // The port is shared across worktrees, loopback aliases and Redis logical databases.
      const path = join(tmpdir(), `jiffoo-verify-${service}-${port}.lock`);
      let fd;
      try { fd = openSync(path, 'wx'); }
      catch (error) {
        if (error.code === 'EEXIST') throw new Error(`Verification resource already reserved: ${path}`);
        throw error;
      }
      held.push({ path, fd });
      writeFileSync(fd, `${process.pid}\n`);
    }
    return release;
  } catch (error) {
    try { release(); }
    catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Verification port reservation failed'); }
    throw error;
  }
}

const require = createRequire(new URL('../apps/api/package.json', import.meta.url));

async function withPostgres(databaseUrl, operation) {
  const { Client } = require('pg');
  const url = new URL(databaseUrl);
  for (const parameter of ['schema', 'connection_limit', 'pool_timeout']) url.searchParams.delete(parameter);
  const client = new Client({ connectionString: url.toString(), connectionTimeoutMillis: 5000, query_timeout: 5000 });
  try {
    await client.connect();
    return await operation(client);
  } finally {
    await client.end();
  }
}

export async function assertIdleVerificationResources(databaseUrl, redisUrl, databaseName, expectedSystem) {
  await withPostgres(databaseUrl, async client => {
    const { rows: [row] } = await client.query(`SELECT current_database() AS name,
      EXISTS (SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
        AND backend_type = 'client backend' AND pid <> pg_backend_pid()) AS busy`);
    if (row.name !== databaseName || row.busy) throw new Error('Verification PostgreSQL target is incorrect or in use.');
    if (expectedSystem) {
      const { rows: [identity] } = await client.query('SELECT system_identifier::text AS id FROM pg_control_system()');
      if (identity.id !== expectedSystem) throw new Error('Verification PostgreSQL system identifier does not match.');
    }
  });
  const Redis = require('ioredis');
  const redis = new Redis(redisUrl, { lazyConnect: true, connectTimeout: 5000, commandTimeout: 5000, retryStrategy: () => null });
  try {
    const id = String(await redis.client('ID'));
    const list = await redis.client('LIST');
    const db = new URL(redisUrl).pathname.slice(1);
    if (list.trim().split('\n').some(line => {
      const fields = Object.fromEntries(line.split(' ').map(part => part.split('=')));
      return fields.id !== id && fields.db === db;
    })) throw new Error('Verification Redis logical database is in use.');
  } finally {
    redis.disconnect();
  }
}

export async function assertReplayedMigrations(databaseUrl, manifest) {
  await withPostgres(databaseUrl, async client => {
    const { rows } = await client.query(`SELECT migration_name, checksum, finished_at,
      rolled_back_at, applied_steps_count FROM public._prisma_migrations ORDER BY migration_name`);
    const pending = new Map(manifest);
    const bad = [];
    for (const row of rows) {
      if (pending.get(row.migration_name) !== row.checksum || !row.finished_at ||
        row.rolled_back_at || row.applied_steps_count !== 1) bad.push(row.migration_name);
      pending.delete(row.migration_name);
    }
    if (bad.length || pending.size) {
      throw new Error(`Unexpected replay ledger: ${[...bad, ...pending.keys()].join(', ')}`);
    }
    console.log(`Verified ${rows.length} replayed migration names, raw-byte checksums and statuses.`);
  });
}

export async function assertPreResetLedger(databaseUrl, manifest, restoreLineEndings) {
  await withPostgres(databaseUrl, async client => {
    const { rows: [table] } = await client.query("SELECT to_regclass('public._prisma_migrations') IS NOT NULL AS present");
    if (!table.present && !restoreLineEndings) return;
    const { rows } = await client.query(`SELECT migration_name, checksum, finished_at,
      rolled_back_at, applied_steps_count FROM public._prisma_migrations`);
    const seen = new Set();
    for (const row of rows) {
      const name = row.migration_name;
      const expected = manifest.get(name);
      const alternative = restoreLineEndings && expected &&
        sha256(Buffer.from(readFileSync(join(migrationRoot, name, 'migration.sql'), 'utf8').replaceAll('\n', '\r\n')));
      if (seen.has(name) || !expected || !row.finished_at || row.rolled_back_at ||
        row.applied_steps_count !== 1 || (row.checksum !== expected && row.checksum !== alternative)) {
        throw new Error(`Unexpected migration ledger entry before reset: ${name}`);
      }
      seen.add(name);
    }
    if (restoreLineEndings && seen.size !== manifest.size) throw new Error('Line-ending recovery requires the complete migration ledger.');
  });
}
