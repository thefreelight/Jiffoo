import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { startUploadTestStorage } from './upload-test-storage.mjs';
import { resetTestPluginSchemas } from './reset-test-plugin-schemas.mjs';
import { localSteps, ciSteps, localShardSteps, executableStepArgs, parallelApiPlan, prepareVerificationSteps, augmentImplicitQuickSteps, splitScopedApiSteps, apiNoDbStage, apiStaticStep } from './verify-steps.mjs';
import { apiVerificationEnvironment, progressLines, runVerificationProcess, verificationCleanup, withNotRunStages } from './verify-run-support.mjs';
import { parseShardArgs, resolvePnpmEntry } from './verify-lane-shards.mjs';
import { laneConfig, validateDatabaseUrl, validateRedisUrl } from './lane-config.mjs';
import { parseSelection, mandatorySuites, mandatoryAdditions, plannedSuiteLines, quickRequirements, isExtensionSourceChange, extensionConsumerTests, vitestSuitePath, impactFeedback, scopedApiTests } from './verify-selection.mjs';
import { assertIdleVerificationResources, assertMigrationFiles, assertPreResetLedger, assertReplayedMigrations, reserveVerificationPorts } from './verify-database-resources.mjs';

const databaseUrl = process.env.DATABASE_URL_TEST;
const quick = process.argv.includes('--quick');
const planOnly = process.argv.includes('--plan');
const selectedArgument = process.argv.slice(2).filter(value => value.startsWith('--test-files='));
const impact = process.argv.includes('--impact');
// The optional local shard mode: `pnpm verify:quick --shards=N` replaces the API suite step of
// the approved runner with the sharded API run of scripts/verify-lane-shards.mjs. It is explicit
// and it is mutually exclusive with the explicit file selection.
const laneShardArguments = process.argv.slice(2).filter(value => value.startsWith('--shards='));
const shardMode = laneShardArguments.length > 0;
const pinnedPostgres = process.env.VERIFY_POSTGRES_SYSTEM_ID;
if (shardMode && pinnedPostgres) throw new Error('A pinned verification database cannot be used with shards.');
const restoreLineEndings = process.env.VERIFY_REPLAY_CRLF_LEDGER === '1';
if (restoreLineEndings && (!quick || !pinnedPostgres || process.env.GITHUB_ACTIONS === 'true')) {
  throw new Error('Line-ending recovery requires a pinned local quick verification database.');
}
// The diagnostic mode runs exactly the requested selection and never the planner's mandatory
// suites. It exists to make the diagnosis of a failure cheap; it is never the certifying gate.
const diagnosticRequested = process.argv.includes('--diagnostic');
if (diagnosticRequested && !quick) {
  console.error('--diagnostic is supported only with --quick (pnpm verify:quick --diagnostic --scope=admin); the full verification always runs every step.');
  process.exit(1);
}
const ciArguments = process.argv.slice(2).filter(value => value.startsWith('--ci-'));
const groupArguments = ciArguments.filter(value => value.startsWith('--ci-group='));
const shardArguments = ciArguments.filter(value => value.startsWith('--ci-shard='));
const group = groupArguments[0]?.slice('--ci-group='.length);
const shard = shardArguments[0]?.slice('--ci-shard='.length);
if (ciArguments.length && (process.env.GITHUB_ACTIONS !== 'true' || quick || selectedArgument.length || groupArguments.length !== 1 || shardArguments.length > 1 || ciArguments.length !== groupArguments.length + shardArguments.length)) {
  console.error('CI group/shard selection requires GitHub Actions and cannot be combined with local selection.');
  process.exit(1);
}
const plannedSteps = group ? ciSteps(databaseUrl, group, shard) : undefined;
const ciInstallDuration = process.env.VERIFY_CI_INSTALL_DURATION;
if (plannedSteps?.some(([name]) => name === 'Install dependencies') && !/^\d+\.\d{2}s$/.test(ciInstallDuration ?? '')) {
  throw new Error('The CI runner must complete and time the frozen dependency installation before starting verification.');
}
if (selectedArgument.length > 1 || selectedArgument.length && !quick) {
  console.error('--test-files is supported exactly once and only with --quick; full verification always runs every step.');
  process.exit(1);
}
if (laneShardArguments.length > 1) {
  console.error('--shards is supported exactly once.');
  process.exit(1);
}
if (shardMode && selectedArgument.length) {
  console.error('--shards and --test-files are mutually exclusive: --shards=N runs the whole API suite in shards, --test-files selects individual files. Use one of them.');
  process.exit(1);
}
if (shardMode && !quick) {
  console.error('--shards is supported only with --quick (pnpm verify:quick --shards=N); the full verification always runs every step.');
  process.exit(1);
}
if (shardMode && group) {
  console.error('--shards cannot be combined with the CI group selection.');
  process.exit(1);
}
if (shardMode && process.argv.slice(2).some(value => value.startsWith('--scope='))) {
  console.error('--shards cannot be combined with --scope: the shard mode runs the full API, Admin and Shop suites.');
  process.exit(1);
}
if (diagnosticRequested && shardMode) {
  console.error('--diagnostic cannot be combined with --shards=N: the shard mode is the certifying full-suite run, the diagnostic mode runs exactly the requested selection.');
  process.exit(1);
}
let shardCount = null;
if (shardMode) {
  try {
    shardCount = parseShardArgs(laneShardArguments).shards;
  } catch (error) {
    console.error(`Invalid --shards argument: ${error.message}`);
    process.exit(1);
  }
}
function gitFiles(args) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.status !== 0) throw new Error('Cannot inspect changed files for mandatory suites.');
  return result.stdout.split('\0').filter(Boolean).map(file => file.replaceAll('\\', '/'));
}
const changed = quick ? [...new Set([...gitFiles(['diff', '--name-only', '-z', 'HEAD']), ...gitFiles(['ls-files', '--others', '--exclude-standard', '-z'])])] : [];
let selection;
try {
  const args = process.argv.slice(2);
  const exists = file => existsSync(resolve(file));
  if (impact) {
    if (!quick || !diagnosticRequested || selectedArgument.length || args.some(value => value.startsWith('--scope='))) {
      throw new Error('--impact requires --quick --diagnostic and cannot be combined with --scope or --test-files.');
    }
    selectedArgument.push(`--test-files=${impactFeedback(changed, exists).join(',')}`);
  }
  selection = parseSelection(impact ? [...args, ...selectedArgument] : args, exists);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
if (selection.diagnostic && !planOnly) {
  console.log('');
  console.log('=== DIAGNOSTIC RUN (not the certifying gate) ===');
  console.log('This run executes exactly the requested selection. The planner\'s mandatory suites are printed below, but they are not run.');
  console.log('A diagnostic run is never delivery evidence: run the certifying gate (pnpm verify:quick) before a commit.');
  console.log('');
}
if (group && selection.scopes.length) throw new Error('CI cannot use local scope selection.');
const selectedFiles = selection.files;
const requestedFiles = Object.fromEntries(Object.entries(selectedFiles).map(([scope, files]) => [scope, [...files]]));
const config = laneConfig();
const preserveQa = process.argv.includes('--preserve-qa');
const qaDeliverySuite = 'tests/routes/digital-delivery-postgres.test.ts';
if (preserveQa && (!selection.diagnostic || group || shardMode || impact || !pinnedPostgres ||
  selectedFiles.api.length !== 1 || selectedFiles.api[0] !== qaDeliverySuite ||
  Object.entries(selectedFiles).some(([app, files]) => app !== 'api' && files.length) ||
  selection.scopes.some(app => app !== 'api'))) {
  throw new Error('--preserve-qa is only for the pinned digital-delivery PostgreSQL diagnostic.');
}
const catalogue = quick ? [...new Set(gitFiles(['ls-files', '--cached', '--others', '--exclude-standard', '-z', 'apps/api/tests', 'apps/admin/tests', 'apps/admin/lib', 'apps/shop/tests', 'packages/shared/src/versioning/__tests__']))].filter(vitestSuitePath) : [];
async function sharedReachability() {
  // The application suites a shared contract or extension package change reaches. The workspace import graph decides it: a suite that
  // cannot reach the changed module cannot be affected by it. The graph is built only when a
  // shared file changed, and an unresolved import keeps its application conservative.
  const changedExtensions = changed.filter(isExtensionSourceChange);
  if (!changedExtensions.length) return null;
  try {
    const { buildImportGraph, affectedSuites } = await import('./module-reachability.mjs');
    const graph = buildImportGraph(process.cwd());
    return affectedSuites(graph, changedExtensions, catalogue);
  } catch (error) {
    // The planner never fails a gate: without the reachability the rule stays conservative.
    console.error(`Extension reachability unavailable (${error.message}); the shared rule stays conservative.`);
    return null;
  }
}
const plannedSuites = mandatorySuites(changed, selection.scopes, catalogue, { sharedSuites: await sharedReachability() });
// The shard mode runs the whole API catalogue and the whole Admin and Shop suites, so the
// planner's mandatory suites are covered by those runs and nothing is added to a selection.
// The diagnostic mode runs exactly the requested selection, so it adds nothing either; it prints
// the planner's suites instead, so the operator still sees what the certifying gate would cover.
const added = shardMode ? [] : mandatoryAdditions(selection, plannedSuites);
const scriptAdditions = [];
if (selection.scopes.includes('extensions')) {
  const explicit = new Set(selectedArgument[0]?.slice('--test-files='.length).split(',') ?? []);
  for (const file of requestedFiles.scripts) {
    if (!explicit.has(file)) scriptAdditions.push({ file, reason: 'Required standalone coverage for extension scope' });
  }
  requestedFiles.scripts = requestedFiles.scripts.filter(file => explicit.has(file));
}
for (const { file, reason } of added) {
  const [, app, ...parts] = file.split('/');
  selectedFiles[app].push(parts.join('/'));
  if (!planOnly) console.log(`Mandatory suite added: ${file} (${reason})`);
}
if (shardMode && !planOnly) console.log(`Shard mode covers ${plannedSuites.length} planner-mandated suite(s) through the full API, Admin and Shop runs.`);
if (selection.scopes.includes('extensions') && !planOnly) {
  console.log('Extension package scope validates standalone packages only; application integration suites are outside this run.');
}
if (!planOnly && (selection.diagnostic || selection.scopes.includes('extensions'))) {
  for (const line of plannedSuiteLines(plannedSuites)) console.log(line);
}
if (!group && quick && !selection.diagnostic) {
  for (const file of extensionConsumerTests(changed)) {
    if (selectedFiles.scripts.includes(file)) continue;
    selectedFiles.scripts.push(file);
    scriptAdditions.push({ file, reason: 'Standalone package consumer for changed extension inputs' });
    if (!planOnly) console.log(`Extension consumer suite added: ${file}`);
  }
}
const requirements = quickRequirements(selection);
const scoped = !shardMode && quick && (selection.scopes.length || selection.explicit || added.length);
const needsDatabase = !scoped || requirements.database;
const parallelPlan = !shardMode && !pinnedPostgres && quick && !selection.diagnostic ? parallelApiPlan(selectedFiles.api) : null;
const selectionPath = resolve('tmp', 'verify-api-selection.json');
const useParallelPlan = Boolean(parallelPlan && !planOnly && dockerAvailable());
const steps = verificationSteps(useParallelPlan);
const separateApiQuality = steps.some(([name]) => name === apiNoDbStage);
const plan = describeVerificationPlan();
if (planOnly) {
  await new Promise(resolve => process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`, resolve));
  process.exit(0);
}
console.log(`=== Verification plan: ${plan.mode} ===`);
console.log(`Requested files: ${Object.values(requestedFiles).flat().length}; appended files: ${plan.appended.length}. Use --plan for exact files and selectors.`);
console.log(`Resources: ${JSON.stringify(plan.resources)}`);
console.log(`Stages: ${steps.map(([name]) => name).join(' → ')}`);
if (parallelPlan) console.log(useParallelPlan
  ? `The API selection of ${parallelPlan.files.length} suite(s) runs in ${parallelPlan.shards} parallel shards.`
  : 'Docker is not available, so the API selection runs in one serial process.');

const pnpmExecPath = process.platform === 'win32' ? resolvePnpmEntry() : undefined;
if (process.platform === 'win32' && !pnpmExecPath) throw new Error('Cannot locate the pnpm JavaScript entry. Start verification through pnpm.');
const pnpm = pnpmExecPath ? process.execPath : 'pnpm';
const pnpmPrefix = process.platform === 'win32' && pnpmExecPath ? [pnpmExecPath] : [];
function resolveVitestEntry(app) {
  const workspaceRequire = createRequire(resolve(app === 'shared' ? 'packages' : 'apps', app, 'package.json'));
  const manifest = workspaceRequire.resolve('vitest/package.json');
  return resolve(dirname(manifest), workspaceRequire(manifest).bin.vitest);
}
const summaryPath = resolve('verify-summary.txt');
const apiDirectory = resolve('apps/api');
const apiRequire = createRequire(join(apiDirectory, 'package.json'));
const prismaClientDirectory = join(dirname(dirname(dirname(apiRequire.resolve('@prisma/client/package.json')))), '.prisma', 'client');
const prismaClientEntry = join(prismaClientDirectory, 'default.js');
const prismaFingerprintPath = join(prismaClientDirectory, '.jiffoo-prisma-fingerprint');
const testDefaults = {
  CI: 'true',
  NODE_ENV: 'test',
  REDIS_URL: `redis://localhost:6379/${config.apiRedisDb}`,
  JWT_SECRET: 'ci-test-secret',
  PLUGIN_SECRETS_KEY: Buffer.alloc(32, 17).toString('base64'),
  PLUGIN_PAGE_TOKEN_SECRET: Buffer.from(Array.from({ length: 32 }, (_, index) => index + 1)).toString('base64'),
  PLUGIN_FILE_URL_SECRET: Buffer.from(Array.from({ length: 32 }, (_, index) => index + 65)).toString('base64'),
  PLUGIN_COMMERCE_CURSOR_SECRET: Buffer.from(Array.from({ length: 32 }, (_, index) => index + 97)).toString('base64'),
};

function preflightFailed(message) {
  console.error(message);
  for (const [name] of steps) console.error(`NOT_RUN: ${name}`);
  console.error('Exit code: 1');
  process.exit(1);
}

if (needsDatabase && !databaseUrl) {
  preflightFailed(`DATABASE_URL_TEST is required. Set it to ${config.databaseName} before verifying.`);
}

let databaseName = config.databaseName;
try {
  if (needsDatabase) validateDatabaseUrl(databaseUrl, config);
} catch (error) {
  preflightFailed(`DATABASE_URL_TEST guard failed: ${error.message}`);
}

if (needsDatabase) console.log(`DATABASE_URL_TEST database: ${databaseName}`);
if (group && databaseName !== 'jiffoo_core_test') {
  preflightFailed('GUARD failed: DATABASE_URL_TEST must target exactly jiffoo_core_test.');
}

const childEnv = { ...process.env, DATABASE_URL: databaseUrl, DATABASE_URL_TEST: databaseUrl };
delete childEnv.JIFFOO_VERIFY_API_ORDER;
delete childEnv.JIFFOO_VERIFY_SEPARATE_API_QUALITY;
if (selection.diagnostic && selectedFiles.api.length) {
  childEnv.JIFFOO_VERIFY_API_ORDER = JSON.stringify(separateApiQuality
    ? scopedApiTests(selectedFiles.api).integration : selectedFiles.api);
}
for (const [name, value] of Object.entries(testDefaults)) {
  childEnv[name] ??= value;
}
let releasePorts;
let uploadStorage;
const cleanup = verificationCleanup({
  stopStorage: () => uploadStorage?.stop(),
  releasePorts: () => releasePorts?.(),
  report: (resource, error) => {
    console.error(`Verification cleanup failed for ${resource}:`, error);
    process.exitCode = 1;
  },
});
process.once('exit', cleanup);
try {
  if (needsDatabase && !group) {
    validateRedisUrl(childEnv.REDIS_URL, config);
    releasePorts = reserveVerificationPorts(databaseUrl, childEnv.REDIS_URL);
    const manifest = assertMigrationFiles();
    await assertIdleVerificationResources(databaseUrl, childEnv.REDIS_URL, databaseName, pinnedPostgres);
    if (preserveQa) await assertReplayedMigrations(databaseUrl, manifest);
    else await assertPreResetLedger(databaseUrl, manifest, restoreLineEndings);
  }
  writeFileSync(summaryPath, '', 'utf8');
  if (needsDatabase && !preserveQa) {
    uploadStorage = await startUploadTestStorage();
    Object.assign(childEnv, uploadStorage.env);
  }
} catch (error) {
  cleanup();
  preflightFailed(`Verification preflight failed: ${error.message}`);
}

function listSchemaFiles(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const entryPath = join(directory, entry.name);
      return entry.isDirectory() ? listSchemaFiles(entryPath) : [entryPath];
    })
    .sort((left, right) => relative(apiDirectory, left).localeCompare(relative(apiDirectory, right)));
}

function getInstalledPackageVersion(packageName) {
  const packageJson = JSON.parse(readFileSync(apiRequire.resolve(`${packageName}/package.json`), 'utf8'));
  return packageJson.version;
}

function getPrismaFingerprint() {
  const hash = createHash('sha256');
  for (const schemaFile of listSchemaFiles(join(apiDirectory, 'prisma', 'schema'))) {
    hash.update(relative(apiDirectory, schemaFile));
    hash.update('\0');
    hash.update(readFileSync(schemaFile));
    hash.update('\0');
  }
  hash.update(`prisma:${getInstalledPackageVersion('prisma')}\0`);
  hash.update(`@prisma/client:${getInstalledPackageVersion('@prisma/client')}\0`);
  return hash.digest('hex');
}

function printGenerateOutput(result) {
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
}

function isWindowsFileLock(output) {
  return /EPERM|EBUSY|operation not permitted|rename/i.test(output);
}

function waitForRetry() {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5_000);
}

function runPrismaGenerate() {
  const fingerprint = getPrismaFingerprint();
  if (existsSync(prismaClientEntry) && existsSync(prismaFingerprintPath) && readFileSync(prismaFingerprintPath, 'utf8').trim() === fingerprint) {
    console.log(`Prisma client up to date (fingerprint ${fingerprint.slice(0, 12)}), generate skipped`);
    return true;
  }

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    console.log(`Prisma generate attempt ${attempt} of 3`);
    const result = spawnSync(pnpm, [...pnpmPrefix, '--filter', 'api', 'exec', 'prisma', 'generate'], {
      cwd: process.cwd(),
      env: childEnv,
      encoding: 'utf8',
    });
    printGenerateOutput(result);
    if (result.status === 0) {
      writeFileSync(prismaFingerprintPath, `${fingerprint}\n`);
      return true;
    }

    const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
    if (!isWindowsFileLock(output) || attempt === 3) {
      if (process.platform === 'win32' && isWindowsFileLock(output)) {
        console.error('The Prisma engine file is locked by another process. Open Resource Monitor (resmon) > CPU > Associated Handles, search query_engine, and close the process that holds it.');
      }
      return false;
    }
    waitForRetry();
  }

  return false;
}

function verificationSteps(useShards) {
  if (preserveQa) return [
    ['Prisma generate', [['--filter', 'api', 'exec', 'prisma', 'generate']]],
    ['Check Prisma migration drift', [['--filter', 'api', 'exec', 'prisma', 'migrate', 'diff', '--from-url', databaseUrl, '--to-schema-datamodel', 'prisma/schema', '--exit-code']]],
    ['Run API tests', [['--filter', 'api', 'exec', 'vitest', 'run', '--config=vitest.qa-delivery.config.ts', qaDeliverySuite]]],
  ];
  const schemaChanged = changed.some(file => file.startsWith('apps/api/prisma/'));
  const options = scoped ? { ...requirements, drift: Boolean(pinnedPostgres) || schemaChanged } : undefined;
  let result = plannedSteps ?? (shardMode
    ? localShardSteps(databaseUrl, shardCount, { drift: schemaChanged })
    : localSteps(databaseUrl, quick, added.length ? ['mandatory'] : selectedArgument, selectedFiles, options));
  if (!shardMode && quick && !selection.explicit && added.length) {
    // Mandatory suites augment the existing default changed-API and full-Shop invocation.
    result = selection.scopes.length
      ? localSteps(databaseUrl, true, [], { api: [], admin: [], shop: [], scripts: [] }, options)
      : localSteps(databaseUrl, true);
    const required = localSteps(databaseUrl, true, ['mandatory'], selectedFiles, options);
    if (options.drift && !result.some(([name]) => name === 'Check Prisma migration drift')) result.splice(4, 0, ...required.filter(([name]) => name === 'Check Prisma migration drift'));
    result = augmentImplicitQuickSteps(result, required);
  }
  if (quick && !scoped && selectedFiles.scripts.length) result.unshift(['Run script tests', [['__node_test__', ...selectedFiles.scripts]]]);
  if (useShards) result = result.map(step => step[0] === 'Run API tests'
    ? [`Run API tests in ${parallelPlan.shards} shards`, [['__lane_shards__', `--shards=${parallelPlan.shards}`, `--files=${selectionPath}`]]]
    : step);
  const split = scoped && selection.explicit && !useShards && selectedFiles.api.length;
  if (split) result = splitScopedApiSteps(result, selectedFiles.api);
  return group ? result : prepareVerificationSteps(result, { apiArtifacts: !split || scopedApiTests(selectedFiles.api).artifacts });
}

function endpoint(value, defaultPort) {
  if (!value) return 'not configured';
  try {
    const url = new URL(value);
    return `${url.hostname}:${url.port || defaultPort}`;
  } catch { return 'invalid URL'; }
}

function describeVerificationPlan() {
  return {
    mode: group ? `CI ${group}${shard ? ` ${shard}` : ''}` : impact ? 'impact diagnostic (not certification)' : selection.diagnostic ? 'diagnostic (not certification)'
      : selection.scopes.includes('extensions') ? 'standalone extensions' : quick ? 'local quick gate' : 'full local gate',
    requested: { scopes: selection.scopes, files: requestedFiles },
    appended: [...added, ...scriptAdditions],
    ...(selection.diagnostic ? { certificationWouldConsider: plannedSuites } : {}),
    ...(preserveQa ? { preservation: 'No reset, schema cleanup, or shared fixture teardown; one guarded PostgreSQL suite.' } : {}),
    resources: {
      lane: config.laneId || 'integration',
      postgres: needsDatabase ? { database: config.databaseName, endpoint: endpoint(databaseUrl, '5432'), pinnedSystem: pinnedPostgres ?? null } : null,
      redis: needsDatabase ? { database: config.apiRedisDb, endpoint: endpoint(process.env.REDIS_URL ?? 'redis://localhost', '6379') } : null,
      ...(steps.some(([name]) => name === 'Run browser E2E') ? { browserRedisDatabase: config.e2eRedisDb } : {}),
      uploadStorage: needsDatabase && !preserveQa,
      shards: shardMode ? shardCount : useParallelPlan ? parallelPlan.shards : null,
      ...(planOnly && parallelPlan ? { conditionalShards: { count: parallelPlan.shards, condition: 'Docker available; separate PostgreSQL and Redis per shard', apiStage: `Run API tests in ${parallelPlan.shards} shards` } } : {}),
    },
    // Only test selectors are printed. Prerequisite commands may contain connection credentials.
    stages: steps.map(([name, commands]) => ({ name, tests: commands.flatMap(args => {
      if (args[0] === '__node_test__') return [{ runner: 'node:test', files: args.slice(1) }];
      if (args[0] === '__lane_shards__') return [{ runner: 'API shards', ...(useParallelPlan ? { files: parallelPlan.files } : { selector: 'full API catalogue' }) }];
      if (args.includes('vitest')) return [{ runner: 'vitest', workspace: args[1], selector: args.slice(5).length ? args.slice(5) : ['workspace catalogue'] }];
      return [];
    }) })),
  };
}

if (useParallelPlan) {
  mkdirSync(dirname(selectionPath), { recursive: true });
  writeFileSync(selectionPath, `${JSON.stringify(parallelPlan.files.map(file => `apps/api/${file}`), null, 2)}\n`, 'utf8');
}

if (!group && steps.some(([, commands]) => commands.some(args => args.includes('--filter') && args.includes('shop') && args.includes('--exclude=tests/availability-http.test.ts')))) {
  console.log('Local Shop verification excludes tests/availability-http.test.ts: browser suites run in CI only.');
}
const apiChildEnv = apiVerificationEnvironment(childEnv);
const noDbApiEnv = { ...apiChildEnv };
for (const key of Object.keys(noDbApiEnv)) {
  if (/^(?:DATABASE_URL|REDIS_URL)(?:_|$)/i.test(key) || key === 'JIFFOO_VERIFY_API_ORDER') delete noDbApiEnv[key];
}
function stageEnv(name, env) {
  return separateApiQuality && (name === apiStaticStep[0] || name === 'Run script tests')
    ? { ...env, JIFFOO_VERIFY_SEPARATE_API_QUALITY: '1' } : env;
}

/** Whether the container runtime of the parallel shards is reachable. */
function dockerAvailable() {
  const result = spawnSync('docker', ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', windowsHide: true, timeout: 60_000 });
  return result.status === 0;
}

function readShardSummary() {
  const path = resolve('tmp', 'lane-shards', 'summary.txt');
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

// The shard summary carries the shard count, the per-shard Test Files / Tests and the coverage
// verdict. Only these parts are copied into the gate summary.
function shardSummaryLines(text) {
  const lines = String(text ?? '').replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  const picked = [];
  for (const header of ['Shards:', 'Run scope:', 'Scope coverage:', 'Totals:', 'Test conclusion:', 'Cleanup conclusion:', 'Delivery status:']) {
    const line = lines.find(candidate => candidate.trimStart().startsWith(header));
    if (line) picked.push(line.trim());
  }
  for (const [title, keep] of [['--- File coverage ---', line => true], ['--- Shard results ---', line => line.trimStart().startsWith('|')]]) {
    const start = lines.indexOf(title);
    if (start < 0) continue;
    const body = [];
    for (const line of lines.slice(start + 1)) {
      if (line.trimStart().startsWith('--- ')) break;
      if (line.trim() && keep(line)) body.push(line.trimEnd());
    }
    picked.push(title, ...body);
  }
  return picked;
}

const results = [];
const testOutputs = [];
let fullApiFiles = [];
let apiFiles = [];
const ciDirectory = group ? process.env.RUNNER_TEMP : undefined;
if (group && !ciDirectory) throw new Error('RUNNER_TEMP is required for CI artifacts.');
for (const [name, commands] of steps) {
  console.log(`\n=== ${name} ===`);
  console.log(`Stage started at ${new Date().toISOString()}`);
  if (group && name === 'Install dependencies') {
    results.push([name, 'PASS', ciInstallDuration]);
    continue;
  }
  const startedAt = performance.now();
  let succeeded = true;
  let replayManifest;

  if (!group && name === 'Run browser E2E') {
    // The standalone runner acquires its own locks and validates its Redis DB
    // before it performs any reset. The application suite is finished here.
    cleanup();
    if (process.exitCode) {
      results.push([name, 'FAIL', '0.00s']);
      break;
    }
  }

  if (name === 'Reset test database') {
    try {
      replayManifest = assertMigrationFiles();
      if (!group) {
        await assertIdleVerificationResources(databaseUrl, childEnv.REDIS_URL, databaseName, pinnedPostgres);
        await assertPreResetLedger(databaseUrl, replayManifest, restoreLineEndings);
      }
      await resetTestPluginSchemas(databaseUrl);
    } catch (error) {
      console.error(error);
      results.push([name, 'FAIL', `${((performance.now() - startedAt) / 1000).toFixed(2)}s`]);
      break;
    }
  }

  for (const args of commands) {
    if (args[0] === '__node_test__') {
      const started = new Date().toISOString();
      const result = await runVerificationProcess(process.execPath, ['--test', '--test-reporter=spec', ...args.slice(1)], {
        cwd: process.cwd(), env: stageEnv(name, childEnv), onOutput: (stream, bytes) => process[stream].write(bytes),
      });
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
      testOutputs.push({ name, kind: 'node', output: `Node test start time: ${started}\n${output}` });
      if (result.status !== 0) {
        if (result.error || result.signal) console.error(`${name}: ${result.error?.message ?? result.signal}`);
        succeeded = false;
        break;
      }
      continue;
    }
    if (args[0] === '__lane_shards__') {
      const started = new Date().toISOString();
      const result = spawnSync(process.execPath, [resolve('scripts', 'verify-lane-shards.mjs'), ...args.slice(1)], {
        cwd: process.cwd(), env: apiChildEnv, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
      });
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
      process.stdout.write(output);
      testOutputs.push({ name, kind: 'shards', output: `Shard run start time: ${started}\n${output}`, detail: readShardSummary() });
      if (result.status !== 0) { succeeded = false; break; }
      continue;
    }
    if (group === 'api' && name === 'Run API tests') {
      const listPath = join(ciDirectory, 'api-files.json');
      const list = spawnSync(pnpm, [...pnpmPrefix, ...executableStepArgs(['--filter', 'api', 'exec', 'vitest', 'list', '--filesOnly', `--json=${listPath}`], resolveVitestEntry)], {
        cwd: process.cwd(), env: apiChildEnv, stdio: 'inherit',
      });
      if (list.status !== 0) { succeeded = false; break; }
      fullApiFiles = JSON.parse(readFileSync(listPath, 'utf8')).map(item => relative(apiDirectory, item.file).replaceAll('\\', '/')).sort();
      args.push('--reporter=default', '--reporter=verbose', '--reporter=json', `--outputFile.json=${join(ciDirectory, 'api-results.json')}`);
    }
    if (args.join(' ') === '--filter api exec prisma generate') {
      if (!runPrismaGenerate()) {
        succeeded = false;
        break;
      }
      continue;
    }
    const vitestRun = args.includes('vitest');
    const capture = vitestRun || name === 'Run browser E2E';
    const progress = vitestRun ? progressLines(line => process.stdout.write(line)) : null;
    if (vitestRun) {
      // CLI reporters replace the config's reporters. Keep the existing API defaults and
      // the CI reporters (including JSON); other workspaces use Vitest's default reporter.
      if (!args.some(arg => arg === '--reporter' || arg.startsWith('--reporter='))) {
        args.push('--reporter=default');
        if (args[1] === 'api') args.push('--reporter=verbose');
      }
      args.push(`--reporter=${resolve('scripts', 'verify-progress.mjs')}`);
    }
    const command = [...pnpmPrefix, ...executableStepArgs(args, resolveVitestEntry)];
    const options = {
      cwd: process.cwd(),
      env: name === apiNoDbStage ? { ...noDbApiEnv, VITEST_MAX_WORKERS: childEnv.VITEST_MAX_WORKERS === '1' ? '1' : '2' } : args[0] === '--filter' && args[1] === 'api'
        ? (args[3] === 'vitest' ? { ...apiChildEnv, VITEST_MAX_WORKERS: '1' } : apiChildEnv)
        : stageEnv(name, childEnv),
    };
    const result = vitestRun
      ? await runVerificationProcess(pnpm, command, { ...options, onOutput: (stream, bytes) => { if (stream === 'stdout') progress.push(bytes); } })
      : spawnSync(pnpm, command, { ...options, ...(capture ? { encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 } : { stdio: 'inherit' }) });
    progress?.finish();
    if (capture) {
      const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
      if (process.env.VERIFY_RAW_OUTPUT_LOG) appendFileSync(process.env.VERIFY_RAW_OUTPUT_LOG, `\n=== ${name} ===\n${output}`, 'utf8');
      testOutputs.push({ name, kind: args.includes('vitest') ? 'vitest' : 'e2e', output });
      if (group === 'api' && name === 'Run API tests' && existsSync(join(ciDirectory, 'api-results.json'))) {
        apiFiles = JSON.parse(readFileSync(join(ciDirectory, 'api-results.json'), 'utf8')).testResults.map(item => relative(apiDirectory, item.name).replaceAll('\\', '/')).sort();
      }
      if (result.status !== 0) {
        process.stdout.write(output);
      } else if (args.includes('vitest') && !quick) {
        const files = new Map();
        for (const line of output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/)) {
          const match = line.match(/\b((?:tests|lib|src)\/\S+?\.(?:test|spec)\.[cm]?[jt]sx?) \((\d+) tests?(?: \| \d+ skipped)?\)/);
          if (match) files.set(match[1], match[0]);
        }
        for (const file of files.values()) console.log(file);
      } else if (name === 'Run browser E2E') {
        for (const line of output.split(/\r?\n/)) {
          if (line.includes('Observed browser contexts:') || line.includes('E2E context guard:')) console.log(line);
        }
      }
    }
    if (result.status !== 0) {
      if (result.error) console.error(`${name}: ${result.error.message}`);
      else if (result.signal) console.error(`${name}: interrupted by ${result.signal}`);
      succeeded = false;
      break;
    }
  }

  if (succeeded && replayManifest) {
    try {
      await assertReplayedMigrations(databaseUrl, replayManifest);
    } catch (error) {
      console.error(error);
      succeeded = false;
    }
  }
  results.push([name, succeeded ? 'PASS' : 'FAIL', `${((performance.now() - startedAt) / 1000).toFixed(2)}s`]);
  if (!succeeded) break;
}

cleanup();
printSummary(withNotRunStages(steps, results), testOutputs);

function printSummary(summary, outputs) {
  const lines = ['=== Final test summary ==='];
  if (!group) {
    const scopeLabel = selection.scopes.join(',') || (requirements.scriptOnly ? 'scripts' : 'default');
    const plannedReasons = [...new Set(plannedSuites.map(suite => suite.reason))];
    const plannerLine = shardMode
      ? `not applicable (the shard mode runs the full API catalogue and the full Admin and Shop suites, covering ${plannedSuites.length} planner-mandated suite(s))`
      : selection.diagnostic
        ? `none (diagnostic run; the certifying gate would also run ${plannedSuites.length} planner-mandated suite(s)${plannedReasons.length ? `: ${plannedReasons.join('; ')}` : ''})`
        : added.map(item => `${item.file} (${item.reason})`).join('; ') || 'none';
    lines.push(`Scope: ${selection.diagnostic ? `${scopeLabel} (diagnostic run; this is not the certifying gate)` : scopeLabel}`, `Lane: ${config.laneId || 'integration'}`, `Database: ${needsDatabase ? databaseName : 'not used'}`, `Planner added suites: ${plannerLine}`);
    if (selection.scopes.includes('extensions')) {
      lines.push('Coverage: standalone packages and selected tooling tests; application integration not run');
    }
    if (selection.diagnostic) {
      lines.push('Delivery status: DIAGNOSTIC (this run is not the certifying gate and is never delivery evidence)');
    }
    if (shardMode) {
      lines.push(`Mode: shard mode (--shards=${shardCount})`,
        'Gate note: the API suite ran in parallel shards. The Prisma generate, the type check, the Admin and Shop lint steps, the test database reset, the Admin suite and the Shop suite ran as well.',
        'Gate note: this mode is not the complete gate: the browser E2E and the serial full-suite run are not part of it.');
    }
  }
  let valid = true;
  for (const { name, kind, output, detail } of outputs) {
    lines.push(`${name}:`);
    const outputLines = output.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
    if (name === 'Run changed API tests' && outputLines.some((line) => line.includes('No test files found'))) {
      lines.push('No changed API test files');
      continue;
    }
    if (kind === 'node') {
      lines.push(...outputLines.filter(line => /^(Node test start time:|# (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) |\u2139 (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) )/.test(line)));
      continue;
    }
    if (kind === 'shards') {
      const shardLines = shardSummaryLines(detail || output);
      const complete = shardLines.some(line => line.startsWith('Shards:'))
        && shardLines.some(line => line.startsWith('Coverage verdict:'))
        && shardLines.some(line => /^\|\s*\d+\s*\|/.test(line));
      if (!complete) {
        console.error(`VERIFY SUMMARY ERROR: ${name} is missing its shard count, its per-shard results or its coverage verdict.`);
        valid = false;
      }
      lines.push(...shardLines);
      continue;
    }
    const expected = kind === 'vitest'
      ? ['Start at', 'Test Files', 'Tests']
      : ['Playwright start time', 'Playwright results'];
    for (const label of expected) {
      const line = outputLines.findLast((candidate) => candidate.trimStart().startsWith(`${label} `) || candidate.trimStart().startsWith(`${label}:`));
      if (!line) {
        console.error(`VERIFY SUMMARY ERROR: ${name} is missing its "${label}" line.`);
        valid = false;
      } else if (label === 'Playwright results' && !/^Playwright results: \d+ passed, \d+ failed, \d+ skipped$/.test(line)) {
        console.error(`VERIFY SUMMARY ERROR: ${name} has no valid Playwright passed/failed/skipped counts.`);
        valid = false;
      } else {
        lines.push(line);
      }
    }
  }
  lines.push('', '| Step | Result | Duration |', '| --- | --- | --- |');
  for (const [name, result, duration] of summary) {
    lines.push(`| ${name} | ${result} | ${duration} |`);
  }
  const exitCode = process.exitCode || (!valid || summary.some(([, result]) => result !== 'PASS') ? 1 : 0);
  process.exitCode = exitCode;
  lines.push(`Exit code: ${exitCode}`);
  const block = `${lines.join('\n')}\n`;
  writeFileSync(summaryPath, block, 'utf8');
  if (group) writeFileSync(join(ciDirectory, 'verify-result.json'), JSON.stringify({ group, shard, results: summary, outputs, fullApiFiles, apiFiles, valid, exitCode }, null, 2));
  process.stdout.write(`\n${block}`);
  return valid;
}
