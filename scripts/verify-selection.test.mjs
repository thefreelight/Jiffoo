import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { apiQualitySuites, extensionConsumerTests, impactFeedback, parseSelection, quickRequirements, mandatorySuites, mandatoryAdditions, plannedSuiteLines, ciOnlyScriptTests, ciOnlyVitestWrappers, localQuickVitestExclusions, orderRuntimeRegressionSuites } from './verify-selection.mjs';
import { apiNoDbStage, apiStaticStep, localSteps, localShardSteps, ciSteps, executableStepArgs, parallelApiPlan, parallelApiThreshold, prepareVerificationSteps, augmentImplicitQuickSteps } from './verify-steps.mjs';
import { apiVerificationEnvironment, progressLines, runVerificationProcess, verificationCleanup, withNotRunStages } from './verify-run-support.mjs';
import VerificationProgress from './verify-progress.mjs';

test('streaming exposes output before completion, preserves literal Windows-compatible argv, and retains the failure verdict', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'jiffoo runner with spaces '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const program = join(dir, 'child with spaces.mjs');
  const marker = join(dir, 'observed live');
  writeFileSync(program, `
    import { existsSync } from 'node:fs';
    const [marker, argument] = process.argv.slice(2);
    console.log('ready');
    const deadline = Date.now() + 5000;
    while (!existsSync(marker) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
    if (!existsSync(marker)) process.exit(99);
    console.log(JSON.stringify(argument));
    console.error('child failed on purpose');
    process.exitCode = 7;
  `);
  const live = [];
  const literal = 'space & (literal) % variable';
  const result = await runVerificationProcess(process.execPath, [program, marker, literal], {
    onOutput(stream, chunk) {
      live.push([stream, chunk.toString()]);
      if (stream === 'stdout' && live.filter(([name]) => name === 'stdout').map(([, text]) => text).join('').includes('ready\n')) {
        writeFileSync(marker, 'the child cannot exit until this output has been observed');
      }
    },
  });
  assert.equal(result.status, 7);
  assert.equal(result.stdout, `ready\n${JSON.stringify(literal)}\n`);
  assert.equal(result.stderr, 'child failed on purpose\n');
  assert.equal(live[0][0], 'stdout');
  const unavailable = await runVerificationProcess(join(dir, 'not an executable'), []);
  assert.equal(unavailable.status, null);
  assert.equal(unavailable.error.code, 'ENOENT');
});

test('the Windows output limit closes the owned child process tree before returning', { skip: process.platform !== 'win32' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'jiffoo runner cleanup '));
  const program = join(dir, 'child.mjs');
  const marker = join(dir, 'grandchild.pid');
  const naturalExit = join(dir, 'grandchild-finished');
  const isAlive = pid => {
    try { process.kill(pid, 0); return true; } catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  };
  t.after(() => {
    const pid = existsSync(marker) ? Number(readFileSync(marker, 'utf8')) : 0;
    if (pid > 0 && isAlive(pid)) process.kill(pid, 'SIGTERM');
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(program, `
    import { spawn } from 'node:child_process';
    import { writeFileSync } from 'node:fs';
    const grandchild = spawn(process.execPath, ['-e', "setTimeout(() => require('node:fs').writeFileSync(process.argv[1], 'natural exit'), 7000)", process.argv[3]], { stdio: 'ignore', windowsHide: true });
    grandchild.once('spawn', () => {
      writeFileSync(process.argv[2], String(grandchild.pid));
      console.log('x'.repeat(1024));
    });
  `);
  const result = await runVerificationProcess(process.execPath, [program, marker, naturalExit], { maxBuffer: 64 });
  const pid = Number(readFileSync(marker, 'utf8'));
  assert.equal(result.status, null);
  assert.equal(result.error.code, 'ENOBUFS');
  assert.equal(existsSync(naturalExit), false);
  assert.equal(isAlive(pid), false);
});

test('progress framing tolerates split UTF-8 and lines without turning arbitrary output into progress', () => {
  const lines = [];
  const stream = progressLines(line => lines.push(line));
  const input = Buffer.from('heartbeat\n[verify progress] file 文件\r\ninterleaved stdout\n[verify progress] complete');
  for (const byte of input) stream.push(Buffer.from([byte]));
  stream.finish();
  assert.deepEqual(lines, ['[verify progress] file 文件\n', '[verify progress] complete\n']);
});

test('Vitest progress counts terminal results once and leaves interrupted files remaining', () => {
  let now = 0;
  const lines = [];
  const reporter = new VerificationProgress({ now: () => now, write: line => lines.push(line) });
  const module = (id, state, cases) => ({ id, relativeModuleId: id, state: () => state, children: {
    allTests: () => cases.map(value => ({ result: () => ({ state: value }) })),
  } });
  const first = module('first.test.ts', 'passed', ['passed', 'skipped']);
  const second = module('second.test.ts', 'failed', ['failed', 'pending']);
  const third = module('third.test.ts', 'queued', []);
  reporter.onTestRunStart([first, second, third]);
  reporter.onTestModuleStart(first);
  now = 150;
  reporter.onTestModuleEnd(first);
  reporter.onTestModuleStart(second);
  now = 600;
  reporter.onTestModuleEnd(second);
  reporter.onTestRunEnd([first, second, third], [], 'interrupted');
  assert.match(lines[1], /file start "first.test.ts".*0\/3 completed, 3 remaining/);
  assert.match(lines.at(-2), /run interrupted.*2\/3 completed, 1 remaining \(1 passed, 1 failed, 0 skipped\); tests=1 passed, 1 failed, 1 skipped, 1 pending/);
  assert.match(lines.at(-1), /slowest files: 0.45s "second.test.ts"; 0.15s "first.test.ts"/);
  assert.equal(lines.filter(line => line.includes('file passed "first.test.ts"')).length, 1);
});

test('a failed stage marks only the remaining planned stages NOT_RUN, including duplicate labels', () => {
  const stages = [['Gate'], ['API'], ['API'], ['Shop']];
  const actual = [['Gate', 'PASS', '0.10s'], ['API', 'FAIL', '0.20s']];
  assert.deepEqual(withNotRunStages(stages, actual), [...actual, ['API', 'NOT_RUN', '0.00s'], ['Shop', 'NOT_RUN', '0.00s']]);
  assert.equal(actual.length, 2);
});

test('plan inspection reports exact selectors and resources without preflight, credentials, or evidence writes', () => {
  const runner = fileURLToPath(new URL('./verify.mjs', import.meta.url));
  const cwd = new URL('../', import.meta.url);
  const summary = new URL('../verify-summary.txt', import.meta.url);
  const lastWrite = () => statSync(summary, { throwIfNoEntry: false })?.mtimeMs;
  const before = lastWrite();
  const env = { ...process.env, LANE_ID: '', VERIFY_POSTGRES_SYSTEM_ID: 'test-only-pin',
    DATABASE_URL_TEST: 'postgresql://example:preview-secret@127.0.0.1:55432/wrong', REDIS_URL: 'redis://:cache-secret@127.0.0.1:56379/15' };
  const args = ['--quick', '--scope=api', '--test-files=apps/api/tests/contract/api-standards.test.ts'];
  const result = spawnSync(process.execPath, [runner, '--plan', '--diagnostic', ...args], { cwd, env, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const plan = JSON.parse(result.stdout);
  assert.match(plan.mode, /diagnostic/);
  assert.deepEqual(plan.requested.files.api, ['tests/contract/api-standards.test.ts']);
  assert.deepEqual(plan.appended, []);
  assert.deepEqual(plan.resources.postgres, { database: 'jiffoo_core_test', endpoint: '127.0.0.1:55432', pinnedSystem: 'test-only-pin' });
  assert.equal(plan.resources.redis.database, 15);
  assert.ok(plan.stages.some(stage => stage.name === 'Build plugin SDK'));
  assert.ok(plan.stages.some(stage => stage.name === 'Run API tests' && stage.tests[0].selector.includes('tests/contract/api-standards.test.ts')));
  assert.doesNotMatch(result.stdout, /preview-secret|cache-secret/);
  assert.equal(lastWrite(), before);
  const packages = spawnSync(process.execPath, [runner, '--quick', '--plan', '--scope=extensions'], { cwd, env, encoding: 'utf8' });
  assert.equal(packages.status, 0, packages.stderr);
  const packagePlan = JSON.parse(packages.stdout);
  assert.deepEqual(packagePlan.requested.files.scripts, []);
  assert.deepEqual(packagePlan.appended.map(suite => suite.file), ['scripts/plugin-sdk-standalone.test.mjs', 'scripts/plugin-bridge-standalone.test.mjs']);
  assert.ok(packagePlan.appended.every(suite => suite.reason === 'Required standalone coverage for extension scope'));
  assert.equal(lastWrite(), before);
  const denied = spawnSync(process.execPath, [runner, '--diagnostic', ...args], { cwd, env, encoding: 'utf8' });
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /DATABASE_URL_TEST guard failed/);
  assert.match(denied.stderr, /NOT_RUN: Run API tests/);
  assert.equal(lastWrite(), before);
});

test('QA preservation is confined to one pinned diagnostic and cannot change the commit gate', () => {
  const runner = fileURLToPath(new URL('./verify.mjs', import.meta.url));
  const cwd = new URL('../', import.meta.url);
  const env = { ...process.env, LANE_ID: '', VERIFY_POSTGRES_SYSTEM_ID: 'qa-plan-pin',
    DATABASE_URL_TEST: 'postgresql://example:preview-secret@127.0.0.1:55432/jiffoo_core_test',
    REDIS_URL: 'redis://127.0.0.1:56379/15' };
  const base = ['--quick', '--plan', '--scope=api'];
  const file = '--test-files=apps/api/tests/routes/digital-delivery-postgres.test.ts';
  const call = (args, runnerEnv = env) => spawnSync(process.execPath, [runner, ...base, ...args], { cwd, env: runnerEnv, encoding: 'utf8' });
  const diagnostic = call(['--diagnostic', '--preserve-qa', file]);
  assert.equal(diagnostic.status, 0, diagnostic.stderr);
  const plan = JSON.parse(diagnostic.stdout);
  assert.match(plan.mode, /diagnostic/);
  assert.equal(plan.resources.uploadStorage, false);
  assert.deepEqual(plan.stages.map(stage => stage.name), ['Prisma generate', 'Check Prisma migration drift', 'Run API tests']);
  assert.doesNotMatch(diagnostic.stdout, /preview-secret/);
  assert.match(call(['--preserve-qa', file]).stderr, /only for the pinned digital-delivery/);
  assert.match(call(['--diagnostic', '--preserve-qa', `${file},apps/api/tests/routes/phase4-identity.test.ts`]).stderr, /only for the pinned digital-delivery/);
  assert.match(call(['--diagnostic', '--preserve-qa', file], { ...env, VERIFY_POSTGRES_SYSTEM_ID: '' }).stderr, /only for the pinned digital-delivery/);
  const gate = call([file]);
  assert.equal(gate.status, 0, gate.stderr);
  assert.ok(JSON.parse(gate.stdout).stages.some(stage => stage.name === 'Reset test database'));
});

test('only reviewed suites bypass service setup, and the API quality suite is executed once', () => {
  const runner = fileURLToPath(new URL('./verify.mjs', import.meta.url));
  const cwd = new URL('../', import.meta.url);
  const tax = 'tests/core/tax-request.test.ts';
  const identity = 'tests/routes/phase4-identity.test.ts';
  const plan = (...files) => {
    const result = spawnSync(process.execPath, [runner, '--quick', '--diagnostic', '--plan',
      `--test-files=${files.map(file => `apps/api/${file}`).join(',')}`], { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const pure = plan(tax);
  assert.equal(pure.resources.postgres, null);
  assert.equal(pure.resources.redis, null);
  assert.equal(pure.resources.uploadStorage, false);
  assert.deepEqual(pure.stages.find(stage => stage.name === apiNoDbStage).tests[0].selector.slice(1).sort(), [...apiQualitySuites].sort());
  assert.ok(!pure.stages.some(stage => ['Reset test database', 'Build plugin SDK', 'Export OpenAPI', 'Run API tests'].includes(stage.name)));
  const mixed = plan(tax, identity);
  assert.equal(mixed.resources.postgres.database, 'jiffoo_core_test');
  assert.ok(mixed.stages.some(stage => stage.name === 'Reset test database'));
  assert.ok(!mixed.stages.some(stage => ['Build plugin SDK', 'Export OpenAPI'].includes(stage.name)));
  assert.deepEqual(mixed.stages.find(stage => stage.name === 'Run API tests').tests[0].selector.filter(arg => !arg.startsWith('--')), [identity]);
});

test('impact feedback covers the registered order behavior and refuses unmapped inputs', () => {
  const changed = 'packages/shared/src/advanced-orders.ts';
  const explicit = 'apps/api/tests/core/tax-request.test.ts';
  const unrelated = 'apps/api/src/core/settings/service.ts';
  const files = [changed, explicit, unrelated, ...orderRuntimeRegressionSuites];
  const exists = file => files.includes(file);
  assert.deepEqual(impactFeedback([changed, explicit, 'docs/verification.md'], exists), [...orderRuntimeRegressionSuites, explicit]);
  assert.throws(() => impactFeedback([changed, unrelated], exists), /No reviewed impact selection/);
  assert.throws(() => impactFeedback([changed], file => file !== orderRuntimeRegressionSuites[0]), /Missing order behavior suite/);
  assert.throws(() => impactFeedback([explicit], () => false), /No reviewed impact selection/);
});

test('API prerequisites work on a fresh checkout for scoped quick, default, shard, and full plans', () => {
  const api = select(['--scope=api', '--test-files=apps/api/tests/contract/api-standards.test.ts']);
  for (const plan of [
    localSteps('url', true, ['selected'], api.files, quickRequirements(api)),
    localSteps('url', true), localShardSteps('url', 4), localSteps('url'),
  ]) {
    const names = prepareVerificationSteps(plan).map(([name]) => name);
    const shared = names.findIndex(name => name === 'Build shared package' || name.startsWith('Type-check'));
    assert.ok(shared >= 0 && names.indexOf(apiStaticStep[0]) > shared);
    for (const prerequisite of ['Build plugin SDK', 'Export OpenAPI']) {
      assert.equal(names.filter(name => name === prerequisite).length, 1);
      assert.ok(names.indexOf(prerequisite) < names.findIndex(name => /^Run (?:changed )?API tests/.test(name)));
    }
  }
  for (const scope of ['admin', 'shop']) {
    const front = select([`--scope=${scope}`]);
    const plan = localSteps('url', true, [], front.files, quickRequirements(front));
    assert.deepEqual(prepareVerificationSteps(plan), plan);
  }
});

test('only the API environment discards a relative frontend URL', () => {
  const frontend = { NEXT_PUBLIC_API_URL: '/api/v1', REDIS_URL: 'redis://localhost:56379/15' };
  assert.deepEqual(apiVerificationEnvironment(frontend), { REDIS_URL: frontend.REDIS_URL });
  assert.equal(frontend.NEXT_PUBLIC_API_URL, '/api/v1');
  const explicit = { NEXT_PUBLIC_API_URL: 'http://localhost:3001/api/v1' };
  assert.deepEqual(apiVerificationEnvironment(explicit), explicit);
});

test('cleanup attempts storage before releasing the port locks and reports failure once', () => {
  const events = [];
  const failure = new Error('Fixture removal failed');
  const close = verificationCleanup({
    stopStorage: () => { events.push('stop'); throw failure; },
    releasePorts: () => events.push('unlock'),
    report: (name, error) => { assert.equal(error, failure); events.push(name); },
  });
  close();
  close();
  assert.deepEqual(events, ['stop', 'upload storage', 'unlock']);
});

test('Vitest execution uses the real Node executable and retains long selections verbatim', () => {
  const files = Array.from({ length: 169 }, (_, index) => `tests/core/long-command-selection-with-workspace-spaces-${index}.test.ts`);
  const args = ['--filter', 'api', 'exec', 'vitest', 'run', ...localQuickVitestExclusions('api'), ...files];
  const original = [...args];
  const node = 'C:\\Program Files\\nodejs\\node.exe';
  const entry = 'C:\\workspace with spaces\\node_modules\\vitest\\vitest.mjs';
  const command = executableStepArgs(args, app => { assert.equal(app, 'api'); return entry; }, node);
  assert.ok(args.join(' ').length > 8192);
  assert.deepEqual(command.slice(0, 5), ['--filter', 'api', 'exec', node, entry]);
  assert.deepEqual(command.slice(5), args.slice(4));
  assert.deepEqual(args, original);
  assert.equal(command.includes('vitest'), false);
  assert.equal(command.some(arg => /^(?:cmd(?:\.exe)?|vitest\.cmd)$/i.test(arg)), false);
  assert.equal(executableStepArgs(args, () => entry)[3], process.execPath);
});

test('Vitest list uses the same launcher and preserves CI catalogue output arguments', () => {
  const args = ['--filter', 'api', 'exec', 'vitest', 'list', '--filesOnly', '--json=C:\\workspace with spaces\\api-files.json'];
  assert.deepEqual(executableStepArgs(args, () => 'vitest.mjs').slice(5), args.slice(4));
  assert.equal(executableStepArgs(args, () => 'vitest.mjs')[4], 'vitest.mjs');
});

test('Vitest command accepts the real binary resolved from each workspace package', () => {
  for (const app of ['api', 'admin', 'shop']) {
    const workspaceRequire = createRequire(new URL(`../apps/${app}/package.json`, import.meta.url));
    const manifest = workspaceRequire.resolve('vitest/package.json');
    const entry = resolve(dirname(manifest), workspaceRequire(manifest).bin.vitest);
    assert.equal(entry.endsWith('vitest.mjs'), true);
    assert.match(readFileSync(entry, 'utf8'), /import '\.\/dist\/cli\.js'/);
    const args = ['--filter', app, 'exec', 'vitest', 'run', 'tests/example with spaces.test.ts'];
    assert.deepEqual(executableStepArgs(args, () => entry), ['--filter', app, 'exec', process.execPath, entry, ...args.slice(4)]);
  }
});

test('non-Vitest verification commands remain unchanged', () => {
  for (const args of [['--filter', 'api', 'exec', 'prisma', 'generate'], ['exec', 'turbo', 'run', 'type-check'], ['verify:e2e']]) {
    assert.equal(executableStepArgs(args), args);
  }
});

const select = args => parseSelection(['--quick', ...args], () => true);
test('order runtime edits preserve the Phase 4 and advanced-order suites across application scopes', () => {
  const contract = 'apps/api/tests/contract/openapi-contract.test.ts';
  const catalogue = [...orderRuntimeRegressionSuites, contract];
  for (const file of catalogue) assert.ok(readFileSync(new URL(`../${file}`, import.meta.url)).length > 0, file);
  const adds = (files) => mandatorySuites(files, ['shop'], catalogue, { sharedSuites: new Map() }).map(({ file }) => file);
  assert.deepEqual(new Set(adds(['apps/api/src/core/order/fulfillment.ts'])), new Set(orderRuntimeRegressionSuites));
  assert.deepEqual(new Set(adds(['apps/api/src/core/guest/routes.ts'])), new Set(catalogue));
  assert.deepEqual(adds(['apps/api/src/core/search/service.ts']), []);
});
test('file selection matches the supported app test patterns and deduplicates UI files', () => {
  const admin = 'apps/admin/lib/navigation.test.tsx';
  const shop = 'apps/shop/tests/plugin-navigation.test.tsx';
  const result = select([`--test-files=${admin},${shop},${shop},apps/api/tests/core/example.spec.ts`]);
  assert.deepEqual(result.files, { api: ['tests/core/example.spec.ts'], admin: ['lib/navigation.test.tsx'], shop: ['tests/plugin-navigation.test.tsx'], shared: [], scripts: [] });
  for (const file of ['apps/api/tests/e2e/browser.test.ts', 'apps/admin/tests/browser.spec.ts', 'apps/shop/tests/invalid.test.js']) {
    assert.throws(() => select([`--test-files=${file}`]), /Invalid explicit test file/);
  }
});

test('Shared versioning tests run with the full catalogue and can be selected without a database', () => {
  const file = 'packages/shared/src/versioning/__tests__/version-parser.test.ts';
  const scope = select(['--scope=shared']);
  const explicit = select([`--test-files=${file}`]);
  assert.deepEqual(quickRequirements(scope), { apps: ['shared'], database: false, scriptOnly: false });
  assert.deepEqual(quickRequirements(explicit), quickRequirements(scope));
  const testStep = localSteps('unused', true, [], scope.files, quickRequirements(scope)).find(([name]) => name === 'Run Shared tests');
  for (const plan of [localSteps('unused'), localShardSteps('unused', 4)]) assert.ok(plan.some(step => step === testStep));
  assert.deepEqual(explicit.files.shared, ['src/versioning/__tests__/version-parser.test.ts']);
  assert.deepEqual(mandatorySuites(['packages/shared/src/versioning/version-parser.ts'], ['api'], [file], { sharedSuites: new Map() }), [{ file, reason: 'Shared versioning changed' }]);
});
test('CI quality keeps the complete Shop catalogue including browser suites', () => {
  const previous = process.env.GITHUB_ACTIONS;
  process.env.GITHUB_ACTIONS = 'true';
  try {
    const commands = ciSteps('url', 'quality').find(([name]) => name === 'Run Shop tests')[1];
    assert.deepEqual(commands, [['--filter', 'shop', 'exec', 'vitest', 'run']]);
    const localCommands = localSteps('url').find(([name]) => name === 'Run Shop tests')[1];
    assert.ok(localCommands[0].includes('--exclude=tests/availability-http.test.ts'));
  } finally {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = previous;
  }
});

test('Shop HTTP suites declare database and production-build prerequisites', () => {
  for (const [file, database] of [['error-semantics-http', true], ['payment-return-http', false]]) {
    const selection = select(['--scope=shop', `--test-files=apps/shop/tests/${file}.test.ts`]);
    const requirements = quickRequirements(selection);
    assert.equal(requirements.database, database);
    assert.equal(requirements.shopBuild, true);
    const names = localSteps('url', true, ['selected'], selection.files, requirements).map(([name]) => name);
    assert.equal(names.includes('Reset test database'), database);
    assert.ok(names.indexOf('Build Shop application') < names.indexOf('Run Shop tests'));
  }
  const selection = select(['--scope=shop']);
  assert.equal(quickRequirements(selection).database, true);
  assert.equal(quickRequirements(selection).shopBuild, true);
});

test('local Shop catalogues exclude the browser suite and explicit browser selection fails', () => {
  assert.throws(() => select(['--test-files=apps/shop/tests/availability-http.test.ts']), /CI-only/);
  const selection = select(['--scope=shop']);
  for (const plan of [localSteps('url', true), localSteps('url', true, [], selection.files, quickRequirements(selection))]) {
    const command = plan.flatMap(([, commands]) => commands).find(args => args.includes('shop') && args.includes('vitest'));
    assert.ok(command.includes('--exclude=tests/availability-http.test.ts'));
  }
});

test('Shop generates Prisma types without starting API services; only API resets the database', () => {
  for (const app of ['admin', 'shop', 'api']) {
    const selection = select([`--scope=${app}`, `--test-files=apps/${app}/tests/example.test.ts`]);
    const requirements = quickRequirements(selection);
    assert.equal(requirements.database, app === 'api');
    const names = localSteps('url', true, ['selected'], selection.files, { ...requirements, drift: true }).map(([name]) => name);
    assert.equal(names.includes('Prisma generate'), app !== 'admin');
    for (const name of ['Reset test database', 'Check Prisma migration drift']) assert.equal(names.includes(name), app === 'api');
    assert.ok(names.includes('Type-check selected scope and shared'));
  }
});
test('audited script-only selection is service-free; CI-only tests cannot enter quick', () => {
  const selection = select(['--test-files=scripts/lane-config.test.mjs']);
  const requirements = quickRequirements(selection);
  assert.equal(requirements.database, false);
  assert.deepEqual(localSteps(undefined, true, ['selected'], selection.files, { ...requirements, drift: true }), [['Run script tests', [['__node_test__', 'scripts/lane-config.test.mjs']]]]);
  for (const file of ciOnlyScriptTests) assert.throws(() => select([`--test-files=${file}`]), /CI-only/);
  for (const file of ciOnlyVitestWrappers) assert.throws(() => select([`--test-files=${file}`]), /CI-only and cannot run through local quick verification/);
  for (const file of ['scripts/unreviewed.test.mjs', 'scripts/../outside.test.mjs']) assert.throws(() => select([`--test-files=${file}`]));
  assert.throws(() => select(['--scope=wrong']));
  assert.throws(() => select(['--scope=admin', '--test-files=apps/api/tests/example.test.ts']));
});

test('conservative selection excludes every CI-only wrapper and inventory rejects unregistered wrappers', () => {
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'apps'], { encoding: 'utf8' }).split('\0').filter(file => /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file));
  const wrappers = files.filter(file => {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
    return /\b(?:spawn|spawnSync|execFile|execFileSync|fork)\s*\(/.test(source) && [...ciOnlyScriptTests, 'scripts/verify-ci.test.mjs'].some(script => source.includes(script));
  });
  assert.deepEqual([...new Set(wrappers), 'apps/shop/tests/availability-http.test.ts'].sort(), [...ciOnlyVitestWrappers].sort());
  const selected = mandatorySuites(['packages/shared/src/index.ts'], ['api'], files).map(item => item.file);
  for (const wrapper of ciOnlyVitestWrappers) assert.equal(selected.includes(wrapper), false);
  assert.ok(selected.includes('apps/api/tests/core/local-trial.test.ts') === false);
});

test('default and scoped quick invocations exclude wrappers while full verification remains complete', () => {
  const files = { api: ['tests/example.test.ts'], admin: [], shop: [], scripts: [] };
  for (const plan of [localSteps('url', true), localSteps('url', true, ['selected'], files, { apps: ['api'], database: true })]) {
    const command = plan.flatMap(([, commands]) => commands).find(args => args.includes('vitest') && args.includes('api'));
    assert.ok(command);
    for (const wrapper of ciOnlyVitestWrappers) if (wrapper.startsWith('apps/api/')) assert.ok(command.includes(`--exclude=${wrapper.slice('apps/api/'.length)}`));
  }
  assert.ok(localSteps('url').flatMap(([, commands]) => commands).flat().includes('--exclude=tests/availability-http.test.ts'));
});
test('mandatory planner expands contract, shared, auth and migration coverage', () => {
  const catalogue = ['apps/api/tests/contract/api-standards.test.ts', 'apps/api/tests/contract/openapi-contract.test.ts', 'apps/api/tests/routes/auth.test.ts', 'apps/api/tests/core/core-migrations.test.ts', 'apps/admin/tests/session.test.tsx', 'apps/shop/tests/example.test.ts'];
  assert.equal(mandatorySuites(['apps/api/src/routes/orders.ts'], ['api'], catalogue).length, 2);
  assert.deepEqual(mandatorySuites(['apps/api/tests/routes/orders.test.ts'], ['api'], catalogue), []);
  assert.equal(mandatorySuites(['apps/api/src/schemas/order.ts'], ['api'], catalogue).length, 2);
  assert.equal(mandatorySuites(['packages/shared/src/index.ts'], ['shop'], catalogue).length, catalogue.length);
  assert.deepEqual(mandatorySuites(['packages/shared/src/index.ts'], ['shop'], catalogue, ['shop']).map(item => item.file), [catalogue[5]]);
  assert.equal(mandatorySuites(['apps/api/src/core/auth/service.ts'], ['api'], catalogue).length, 2);
  assert.equal(mandatorySuites(['apps/api/prisma/schema/order.prisma'], ['api'], catalogue)[0].file, catalogue[3]);
  assert.equal(mandatorySuites(['apps/api/prisma/migrations/new/migration.sql'], ['api'], catalogue).length, 1);
  assert.deepEqual(mandatorySuites(['docs/example.md'], [], catalogue), []);
});
test('the shared rule selects the suites that reach the changed module', () => {
  const catalogue = ['apps/api/tests/core/api.test.ts', 'apps/shop/tests/example.test.ts'];
  const reachable = new Map([['apps/api/tests/core/api.test.ts', 'packages/shared/src/index.ts']]);
  assert.deepEqual(mandatorySuites(['packages/shared/src/index.ts'], ['api'], catalogue, { sharedSuites: reachable }).map(item => item.file),
    ['apps/api/tests/core/api.test.ts']);
  assert.deepEqual(mandatorySuites(['packages/shared/src/index.ts'], ['api'], catalogue, { sharedSuites: new Map() }), []);
  // Without the reachability of the workspace the rule stays conservative.
  assert.equal(mandatorySuites(['packages/shared/src/index.ts'], ['shop'], catalogue).length, catalogue.length);
});
test('the diagnostic mode is refused without --quick, with --shards and without a selection', () => {
  assert.throws(() => parseSelection(['--diagnostic', '--scope=admin'], () => true), /--diagnostic requires --quick/);
  assert.throws(() => parseSelection(['--quick', '--diagnostic', '--shards=2', '--scope=admin'], () => true), /--diagnostic cannot be combined with --shards/);
  assert.throws(() => parseSelection(['--quick', '--diagnostic'], () => true), /--diagnostic requires --scope= and\/or --test-files=/);
});
test('a diagnostic selection keeps exactly the named files and adds no planner suite', () => {
  const catalogue = ['apps/api/tests/contract/api-standards.test.ts', 'apps/admin/tests/example.test.ts'];
  const changed = ['packages/shared/src/index.ts'];
  const certifying = parseSelection(['--quick', '--scope=admin', '--test-files=apps/admin/tests/example.test.ts'], () => true);
  const diagnostic = parseSelection(['--quick', '--diagnostic', '--scope=admin', '--test-files=apps/admin/tests/example.test.ts'], () => true);
  assert.equal(certifying.diagnostic, false);
  assert.equal(diagnostic.diagnostic, true);
  assert.deepEqual(diagnostic.scopes, ['admin']);
  assert.deepEqual(diagnostic.files.admin, ['tests/example.test.ts']);
  assert.deepEqual(diagnostic.files.api, []);
  assert.deepEqual(diagnostic.files.scripts, []);
  assert.deepEqual(quickRequirements(diagnostic), { apps: ['admin'], database: false, scriptOnly: false });
  const planned = mandatorySuites(changed, certifying.scopes, catalogue);
  assert.deepEqual(planned.map(item => item.file), catalogue);
  assert.deepEqual(mandatoryAdditions(certifying, planned).map(item => item.file), ['apps/api/tests/contract/api-standards.test.ts']);
  assert.deepEqual(mandatoryAdditions(diagnostic, planned), []);
});
test('the diagnostic mode keeps the scope and the file validation of the certifying selection', () => {
  assert.throws(() => parseSelection(['--quick', '--diagnostic', '--scope=wrong'], () => true), /Unknown verification scope/);
  assert.throws(() => parseSelection(['--quick', '--diagnostic', '--test-files=scripts/../outside.test.mjs'], () => true), /Invalid explicit test file/);
  assert.throws(() => parseSelection(['--quick', '--diagnostic', '--test-files=apps/api/tests/core/local-trial.test.ts'], () => true), /CI-only/);
  assert.throws(() => parseSelection(['--quick', '--diagnostic', '--scope=admin', '--test-files=apps/api/tests/example.test.ts'], () => true), /outside the requested scope/);
});
test('the diagnostic planner listing names every suite with its reason', () => {
  const lines = plannedSuiteLines([
    { file: 'apps/api/tests/contract/api-standards.test.ts', reason: 'API contract surface changed' },
    { file: 'apps/admin/tests/session.test.tsx', reason: 'Authentication or permissions changed' },
  ]);
  assert.equal(lines[0], 'Certifying gate would also run 2 planner-mandated suite(s): API contract surface changed; Authentication or permissions changed');
  assert.deepEqual(lines.slice(1), [
    '  Certifying gate would also run: apps/api/tests/contract/api-standards.test.ts (API contract surface changed)',
    '  Certifying gate would also run: apps/admin/tests/session.test.tsx (Authentication or permissions changed)',
  ]);
  assert.deepEqual(plannedSuiteLines([]), ['Certifying gate would also run 0 planner-mandated suite(s)']);
});
test('existing default quick and explicit application catalogues are unchanged', () => {
  assert.deepEqual(localSteps('url', true).map(([name]) => name), [apiStaticStep[0], 'Prisma generate', 'Type-check API, Admin, Shop and shared', 'Lint Admin', 'Lint Shop', 'Reset test database', 'Build Shop application', 'Run changed API tests', 'Run Shop tests']);
  const files = { api: ['tests/example.test.ts'], admin: [], shop: [] };
  const plan = localSteps('url', true, ['selected'], files);
  assert.deepEqual(plan.at(-1), ['Run API tests', [['--filter', 'api', 'exec', 'vitest', 'run', ...localQuickVitestExclusions('api'), 'tests/example.test.ts']]]);
  assert.deepEqual(quickRequirements(select([])), { apps: ['api', 'admin', 'shop'], database: true, scriptOnly: false, shopBuild: true });
});
test('a wide API selection runs in parallel shards and a narrow one stays serial', () => {
  const narrow = Array.from({ length: parallelApiThreshold - 1 }, (_, index) => `tests/core/example-${index}.test.ts`);
  assert.equal(parallelApiPlan(narrow), null);
  assert.equal(parallelApiPlan([]), null);
  assert.equal(parallelApiPlan(undefined), null);
  const wide = Array.from({ length: parallelApiThreshold }, (_, index) => `tests/core/example-${index}.test.ts`);
  const plan = parallelApiPlan(wide);
  assert.equal(plan.shards, 2);
  assert.equal(plan.files.length, parallelApiThreshold);
  // The same file named twice is one suite.
  assert.equal(parallelApiPlan([...wide, wide[0]]).files.length, parallelApiThreshold);
  assert.equal(parallelApiPlan(Array.from({ length: 100 }, (_, index) => `tests/core/example-${index}.test.ts`)).shards, 4);
  assert.equal(parallelApiPlan(Array.from({ length: 217 }, (_, index) => `tests/core/example-${index}.test.ts`)).shards, 4);
});
test('existing invocation catalogues retain their behavior apart from explicit quality steps', async () => {
  const original = execFileSync('git', ['show', 'HEAD:scripts/verify-steps.mjs'], { encoding: 'utf8' });
  const executable = original.replace(/^import .* from '\.\/verify-selection\.mjs';\r?\n/m, '');
  const previous = await import(`data:text/javascript;base64,${Buffer.from('const localQuickVitestExclusions = () => [];\n' + executable).toString('base64')}`);
  const withoutExclusions = plan => plan.filter(([name]) => !['Build Shop application', 'Check standalone extension packages', 'Lint Admin', 'Run verification script tests', 'Run Shared tests', apiStaticStep[0]].includes(name)).map(([name, commands]) => [name, commands.map(args => args.filter(arg => !arg.startsWith('--exclude=')))]);
  assert.deepEqual(withoutExclusions(localSteps('url')), withoutExclusions(previous.localSteps('url')));
  assert.deepEqual(withoutExclusions(localSteps('url', true)), withoutExclusions(previous.localSteps('url', true)));
  for (const app of ['api', 'admin', 'shop']) {
    const files = { api: [], admin: [], shop: [] };
    files[app].push('tests/example.test.ts');
    assert.deepEqual(withoutExclusions(localSteps('url', true, ['selected'], files)), withoutExclusions(previous.localSteps('url', true, ['selected'], files)));
  }
});

test('implicit quick runs cover planner additions without reexecuting suites', () => {
  const files = { api: ['tests/contract/contract.test.ts'], admin: ['tests/session.test.ts'], shop: ['tests/session.test.ts'], scripts: [] };
  const plan = augmentImplicitQuickSteps(localSteps('url', true), localSteps('url', true, ['mandatory'], files));
  const find = name => plan.filter(([step]) => step === name).map(([, commands]) => commands[0]);
  assert.equal(find('Run Shop tests').length, 1);
  assert.ok(!find('Run Shop tests')[0].includes(files.shop[0]));
  assert.ok(find('Run Admin tests')[0].includes(files.admin[0]));
  assert.ok(find('Run changed API tests')[0].includes(`--exclude=${files.api[0]}`));
  assert.ok(find('Run API tests')[0].includes(files.api[0]));
});

test('scoped lint runs both independent packages together when a shared change adds Admin', () => {
  const adminFile = 'apps/admin/tests/lib/frontend-auth-rejection.test.ts';
  const selection = parseSelection(['--quick', '--scope=shop', '--test-files=apps/shop/tests/edge-deadline.test.ts'], () => true);
  const suites = mandatorySuites(['packages/shared/api/auth-rejection.ts'], selection.scopes, [adminFile], {
    sharedSuites: new Map([[adminFile, 'packages/shared/api/auth-rejection.ts']]),
  });
  for (const { file } of mandatoryAdditions(selection, suites)) selection.files.admin.push(file.replace('apps/admin/', ''));
  const lint = planned => localSteps('url', true, ['selected'], planned.files, quickRequirements(planned))
    .filter(([name]) => name.startsWith('Lint '));
  assert.deepEqual(lint(selection), [
    ['Lint Admin and Shop', [['--filter', 'admin', '--filter', 'shop', '--parallel', 'run', 'lint']]],
  ]);
  assert.deepEqual(lint(select(['--scope=admin'])), [['Lint Admin', [['--filter', 'admin', 'lint']]]]);
  assert.deepEqual(lint(select(['--scope=shop'])), [['Lint Shop', [['--filter', 'shop', 'lint']]]]);
});
test('CI workflow changes only the push branch list and retains manual trigger', () => {
  const require = createRequire(import.meta.url);
  const workflow = require('yaml').parse(readFileSync(new URL('../.github/workflows/ci.yml', import.meta.url), 'utf8'));
  assert.deepEqual(workflow.on, { push: { branches: ['dev', 'codex/lane-*'] }, workflow_dispatch: null });
  assert.ok(workflow.jobs.api && workflow.jobs.quality && workflow.jobs.e2e);
  const original = require('yaml').parse(execFileSync('git', ['show', 'HEAD:.github/workflows/ci.yml'], { encoding: 'utf8' }));
  original.on.push.branches = ['dev', 'codex/lane-*'];
  assert.deepEqual(workflow, original);
});

test('the backend gate is mandatory for API and CI quality but not for browser or DB shards', () => {
  const previous = process.env.GITHUB_ACTIONS;
  process.env.GITHUB_ACTIONS = 'true';
  try {
    assert.ok(ciSteps('url', 'quality').some(([name]) => name === apiStaticStep[0]));
    assert.ok(!ciSteps('url', 'api', '1/4').some(([name]) => name === apiStaticStep[0]));
    assert.ok(!ciSteps('url', 'e2e').some(([name]) => name === apiStaticStep[0]));
  } finally {
    if (previous === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = previous;
  }
});

test('package verification follows SDK source composition without selecting unrelated packages', () => {
  const sdk = 'scripts/plugin-sdk-standalone.test.mjs';
  const bridge = 'scripts/plugin-bridge-standalone.test.mjs';
  assert.deepEqual(extensionConsumerTests(['packages/shared/src/extensions/plugin-contract.ts']), [sdk]);
  assert.deepEqual(extensionConsumerTests(['packages/plugin-sdk/scripts/build.mjs']), [sdk]);
  assert.deepEqual(extensionConsumerTests(['packages/plugin-bridge/src/protocol.ts']), [sdk, bridge]);
  assert.deepEqual(extensionConsumerTests(['pnpm-lock.yaml']), [sdk, bridge]);
  assert.deepEqual(extensionConsumerTests(['apps/api/src/core/order/service.ts']), []);
  assert.deepEqual(mandatorySuites(['packages/plugin-bridge/src/protocol.ts'], ['api'], [], {
    sharedSuites: new Map([['apps/shop/tests/bridge.test.ts', 'packages/plugin-bridge/src/protocol.ts']]),
  }), [{ file: 'apps/shop/tests/bridge.test.ts', reason: 'Extension package changed; the suite reaches packages/plugin-bridge/src/protocol.ts' }]);
});

test('pack-and-install checks are part of CI quality, not repeated in API shards', () => {
  const prior = process.env.GITHUB_ACTIONS;
  process.env.GITHUB_ACTIONS = 'true';
  try {
    const step = ['Check standalone extension packages', [['run', 'test:extension-packages']]];
    assert.deepEqual(ciSteps('url', 'quality').find(([name]) => name === step[0]), step);
    assert.ok(!ciSteps('url', 'api', '1/4').some(([name]) => name === step[0]));
  } finally {
    if (prior === undefined) delete process.env.GITHUB_ACTIONS;
    else process.env.GITHUB_ACTIONS = prior;
  }
});

test('the explicit extension package scope always packs both packages and cannot select API tests', () => {
  const scope = parseSelection(['--quick', '--scope=extensions', '--test-files=scripts/architecture-fitness-proposal.test.mjs'], () => true);
  assert.deepEqual(quickRequirements(scope), { apps: [], database: false, scriptOnly: true });
  assert.deepEqual(scope.files.scripts, ['scripts/plugin-sdk-standalone.test.mjs', 'scripts/plugin-bridge-standalone.test.mjs', 'scripts/architecture-fitness-proposal.test.mjs']);
  assert.deepEqual(mandatoryAdditions(scope, [{ file: 'apps/api/tests/core/test.test.ts', reason: 'application-only' }]), []);
  assert.throws(() => parseSelection(['--quick', '--scope=extensions', '--scope=api'], () => true), /cannot be combined/);
  assert.throws(() => parseSelection(['--quick', '--scope=extensions', '--test-files=apps/api/tests/core/test.test.ts'], () => true), /only runs package/);
});
