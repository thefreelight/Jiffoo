import { apiQualitySuites, localQuickVitestExclusions, scopedApiTests } from './verify-selection.mjs';

export const apiStaticStep = ['Check API lint and architecture', [['exec', 'node', '--test', 'scripts/backend-quality.test.mjs']]];
export const apiNoDbStage = 'Run database-free API tests';

export const apiBuildStep = ['Build API', [['--filter', 'api', 'build']]];
const adminLintStep = ['Lint Admin', [['--filter', 'admin', 'lint']]];
const shopLintStep = ['Lint Shop', [['--filter', 'shop', 'lint']]];
const frontendLintStep = ['Lint Admin and Shop', [['--filter', 'admin', '--filter', 'shop', '--parallel', 'run', 'lint']]];
const exportOpenApiStep = ['Export OpenAPI', [['--filter', 'api', 'export:openapi']]];
const pluginSdkBuildStep = ['Build plugin SDK', [['--filter', '@jiffoo-core/plugin-sdk', 'build']]];
const sharedTestsStep = ['Run Shared tests', [['--filter', 'shared', 'exec', 'vitest', 'run', 'src/versioning/__tests__/']]];
const testStepNames = { api: 'Run API tests', admin: 'Run Admin tests', shop: 'Run Shop tests', shared: sharedTestsStep[0] };
const scriptTestsStep = ['Run verification script tests', [['__node_test__',
  'scripts/architecture-fitness-proposal.test.mjs',
  'scripts/lane-config.test.mjs',
  'scripts/lane-provision.test.mjs',
  'scripts/maintenance-proof.test.mjs',
  'scripts/module-reachability.test.mjs',
  'scripts/plugin-ui-standalone.test.mjs',
  'scripts/storage-secret.test.mjs',
  'scripts/verify-lane-shards.test.mjs',
  'scripts/verify-selection.test.mjs',
  'scripts/visual-compare.test.mjs',
]]];

export function prepareVerificationSteps(steps, { apiArtifacts = true } = {}) {
  const result = [...steps];
  const quality = result.findIndex(([name]) => name === apiStaticStep[0]);
  const shared = result.findIndex(([name]) => name === 'Build shared package' || name.startsWith('Type-check'));
  if (quality >= 0 && shared > quality) result.splice(shared, 0, ...result.splice(quality, 1));

  const apiRun = result.findIndex(([name]) => /^Run (?:changed )?API tests\b/.test(name));
  if (apiArtifacts && apiRun >= 0) {
    const generated = [pluginSdkBuildStep, exportOpenApiStep]
      .filter(([name]) => !result.some(([step]) => step === name));
    result.splice(apiRun, 0, ...generated);
  }
  return result;
}

export function splitScopedApiSteps(steps, files) {
  const { pure, integration } = scopedApiTests(files);
  const includesQuality = steps.some(([name, commands]) => name === apiStaticStep[0]
    || name === 'Run script tests' && commands.some(args => args.includes('scripts/backend-quality.test.mjs')));
  const noDb = [...new Set([...pure, ...(includesQuality ? apiQualitySuites : [])])];
  const apiIndex = steps.findIndex(([name]) => name === 'Run API tests');
  if (apiIndex < 0) return steps;
  const apiStep = steps[apiIndex];
  const [name, [args]] = apiStep;
  const remaining = args.filter(arg => !pure.includes(arg));
  const result = [...steps.slice(0, apiIndex),
    ...(noDb.length ? [[apiNoDbStage, [['--filter', 'api', 'exec', 'vitest', 'run', '--config=vitest.nodb.config.ts', ...noDb]]]] : []),
    ...(integration.length ? [[name, [remaining]]] : []),
    ...steps.slice(apiIndex + 1)];
  return result;
}

export function augmentImplicitQuickSteps(defaults, required) {
  const result = defaults.map(([name, commands]) => [name, commands.map(args => [...args])]);
  for (const [name, commands] of required) {
    if (!name.startsWith('Run ')) continue;
    if (!name.includes('API') && result.some(([step]) => step === name)) continue;
    if (name === 'Run API tests') {
      const changed = result.find(([step]) => step === 'Run changed API tests' || step === 'Run API tests');
      const isChanged = changed?.[1][0].includes('--changed');
      if (changed && !isChanged) continue;
      if (isChanged) changed[1][0].push(...commands[0].slice(5).filter(arg => !arg.startsWith('--')).map(file => `--exclude=${file}`));
    }
    result.push([name, commands]);
  }
  return result;
}

/**
 * The number of API suites above which a scoped selection runs in parallel shards.
 *
 * One serial Vitest process spends most of its time waiting for the database, so a selection of
 * many suites costs the sum of their durations. The same selection in shards, each against its
 * own database, costs the slowest shard. Below the threshold the containers of the shards cost
 * more than the serial run saves, so the selection stays serial.
 */
export const parallelApiThreshold = 24;

/**
 * The parallel plan of a scoped API selection, or null when the selection stays serial.
 *
 * The shard count follows the size of the selection: two shards pay for the containers from
 * about two dozen suites, and four shards are the widest the approved runner uses.
 */
export function parallelApiPlan(apiFiles) {
  const files = [...new Set((apiFiles ?? []).filter(Boolean))];
  if (files.length < parallelApiThreshold) return null;
  const shards = Math.min(4, Math.max(2, Math.ceil(files.length / 25)));
  return { shards, files };
}

// Keep pnpm's workspace environment while avoiding the Windows Vitest CMD shim.
export function executableStepArgs(args, resolveVitestEntry, nodeExecutable = process.execPath) {
  if (args[0] !== '--filter' || args[2] !== 'exec' || args[3] !== 'vitest') return args;
  return [...args.slice(0, 3), nodeExecutable, resolveVitestEntry(args[1]), ...args.slice(4)];
}

export function localSteps(databaseUrl, quick = false, selectedArgument = [], selectedFiles = { api: [], admin: [], shop: [] }, options) {
if (quick && options) {
  const { apps, database } = options;
  const lintSteps = apps.includes('admin') && apps.includes('shop') ? [frontendLintStep]
    : [adminLintStep, shopLintStep].filter(([, [args]]) => apps.includes(args[1]));
  return [
    ...(selectedFiles.scripts?.length ? [['Run script tests', [['__node_test__', ...selectedFiles.scripts]]]] : []),
    ...(apps.includes('api') && !selectedFiles.scripts?.includes('scripts/backend-quality.test.mjs') ? [apiStaticStep] : []),
    // Shop type-check includes HTTP fixtures that import the API Prisma client.
    ...(database || apps.includes('api') || apps.includes('shop') ? [['Prisma generate', [['--filter', 'api', 'exec', 'prisma', 'generate']]]] : []),
    ...(apps.length ? [['Type-check selected scope and shared', [['--filter', 'shared', 'build'], ['exec', 'turbo', 'run', 'type-check', ...[...new Set([...apps, 'shared'])].map(app => `--filter=${app}`)]]]] : []),
    ...lintSteps,
    ...(database ? [['Reset test database', [['--filter', 'api', 'exec', 'prisma', 'migrate', 'reset', '--force', '--skip-seed', '--skip-generate']]]] : []),
    ...(database && options.drift ? [['Check Prisma migration drift', [['--filter', 'api', 'exec', 'prisma', 'migrate', 'diff', '--from-url', databaseUrl, '--to-schema-datamodel', 'prisma/schema', '--exit-code']]]] : []),
    ...(options.shopBuild ? [['Build Shop application', [['--filter', 'shop', 'build']]]] : []),
    ...apps.filter(app => selectedFiles[app]?.length || !selectedArgument.length).map(app =>
      app === 'shared' && !selectedFiles[app]?.length ? sharedTestsStep : [
        testStepNames[app],
        [['--filter', app, 'exec', 'vitest', 'run', ...localQuickVitestExclusions(app), ...(selectedFiles[app] ?? []), ...(!selectedArgument.length && app === 'api' ? ['--changed', '--passWithNoTests'] : [])]],
      ]),
  ];
}
return quick
  ? [
      ...(!selectedArgument.length || selectedFiles.api.length ? [apiStaticStep] : []),
      ['Prisma generate', [['--filter', 'api', 'exec', 'prisma', 'generate']]],
      ['Type-check API, Admin, Shop and shared', [['--filter', 'shared', 'build'], ['exec', 'turbo', 'run', 'type-check', '--filter=api', '--filter=admin', '--filter=shop', '--filter=shared']]],
      adminLintStep,
      ['Lint Shop', [['--filter', 'shop', 'lint']]],
      ['Reset test database', [['--filter', 'api', 'exec', 'prisma', 'migrate', 'reset', '--force', '--skip-seed']]],
      ...(!selectedArgument.length || selectedFiles.shop.some(file => ['tests/error-semantics-http.test.ts', 'tests/payment-return-http.test.ts'].includes(file)) ? [['Build Shop application', [['--filter', 'shop', 'build']]]] : []),
      ...(selectedArgument.length
        ? Object.entries(selectedFiles).filter(([app, files]) => testStepNames[app] && files.length).map(([app, files]) => [testStepNames[app], [['--filter', app, 'exec', 'vitest', 'run', ...localQuickVitestExclusions(app), ...files]]])
        : [
            ['Run changed API tests', [['--filter', 'api', 'exec', 'vitest', 'run', ...localQuickVitestExclusions('api'), '--changed', '--passWithNoTests']]],
            ['Run Shop tests', [['--filter', 'shop', 'exec', 'vitest', 'run', ...localQuickVitestExclusions('shop')]]],
          ]),
    ]
  : [
      ['Install dependencies', [['install', '--frozen-lockfile']]],
      apiStaticStep,
      scriptTestsStep,
      ['Check standalone extension packages', [['run', 'test:extension-packages']]],
      ['Validate and generate Prisma client', [['--filter', 'api', 'exec', 'prisma', 'validate'], ['--filter', 'api', 'exec', 'prisma', 'generate']]],
      ['Build shared package', [['--filter', 'shared', 'build']]],
      ['Build admin application', [['--filter', 'admin', 'build']]],
      ['Build Shop application', [['--filter', 'shop', 'build']]],
      pluginSdkBuildStep,
      ['Build plugin UI', [['--filter', '@jiffoo/plugin-ui', 'build']]],
      ['Type-check workspace', [['exec', 'turbo', 'run', 'type-check', '--continue=always', '--force']]],
      adminLintStep,
      ['Lint Shop', [['--filter', 'shop', 'lint']]],
      exportOpenApiStep,
      ['Reset test database', [['--filter', 'api', 'exec', 'prisma', 'migrate', 'reset', '--force', '--skip-seed']]],
      ['Check Prisma migration drift', [['--filter', 'api', 'exec', 'prisma', 'migrate', 'diff', '--from-url', databaseUrl, '--to-schema-datamodel', 'prisma/schema', '--exit-code']]],
      sharedTestsStep,
      ['Run API tests', [['--filter', 'api', 'exec', 'vitest', 'run']]],
      ['Run Admin tests', [['--filter', 'admin', 'exec', 'vitest', 'run']]],
      ['Run Shop tests', [['--filter', 'shop', 'exec', 'vitest', 'run', ...localQuickVitestExclusions('shop')]]],
      ['Run browser E2E', [['verify:e2e']]],
    ];
}

// Shard mode of the approved runner: `pnpm verify:quick --shards=N` keeps every step of the
// quick gate and replaces the API suite with the sharded API run of scripts/verify-lane-shards.mjs.
// The step list is built here, the sharded run itself is executed by the shard script.
export function localShardSteps(databaseUrl, shardCount, options = {}) {
  return [
    apiStaticStep,
    ['Prisma generate', [['--filter', 'api', 'exec', 'prisma', 'generate']]],
    ['Type-check API, Admin, Shop and shared', [['--filter', 'shared', 'build'], ['exec', 'turbo', 'run', 'type-check', '--filter=api', '--filter=admin', '--filter=shop', '--filter=shared']]],
    adminLintStep,
    ['Lint Shop', [['--filter', 'shop', 'lint']]],
    ['Reset test database', [['--filter', 'api', 'exec', 'prisma', 'migrate', 'reset', '--force', '--skip-seed']]],
    ...(options.drift ? [['Check Prisma migration drift', [['--filter', 'api', 'exec', 'prisma', 'migrate', 'diff', '--from-url', databaseUrl, '--to-schema-datamodel', 'prisma/schema', '--exit-code']]]] : []),
    sharedTestsStep,
    [`Run API tests in ${shardCount} shards`, [['__lane_shards__', `--shards=${shardCount}`]]],
    ['Run Admin tests', [['--filter', 'admin', 'exec', 'vitest', 'run']]],
    ['Build Shop application', [['--filter', 'shop', 'build']]],
    ['Run Shop tests', [['--filter', 'shop', 'exec', 'vitest', 'run', ...localQuickVitestExclusions('shop')]]],
  ];
}

export function ciSteps(databaseUrl, group, shard) {
  if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('CI selection requires GITHUB_ACTIONS === true.');
  if (!['api', 'quality', 'e2e', 'compose', 'release-verify', 'backup', 'update-no-migration', 'update-migration'].includes(group)) throw new Error('Unknown CI group.');
  if (group === 'api' ? !/^[1-4]\/4$/.test(shard ?? '') : shard !== undefined) throw new Error('Only API groups accept a shard, from 1/4 to 4/4.');
  if (group === 'compose') return [['Run Docker Compose acceptance', [['verify:compose']]]];
  if (group === 'release-verify') return [['Run release verification acceptance', [['verify:release']]]];
  if (group === 'backup') return [['Run backup and restore acceptance', [['verify:backup']]]];
  if (group === 'update-no-migration') return [['Run no-migration update acceptance', [['verify:update', '--profile=core', '--partition=no-migration']]]];
  if (group === 'update-migration') return [['Run migration update acceptance', [['verify:update', '--profile=core', '--partition=migration']]]];
  const common = new Set(['Install dependencies', 'Validate and generate Prisma client', 'Build shared package', 'Build plugin SDK', 'Build plugin UI', 'Reset test database', 'Check Prisma migration drift']);
  const tests = new Set([...Object.values(testStepNames), 'Run browser E2E']);
  const selected = localSteps(databaseUrl).filter(([name]) => common.has(name) || (group === 'api' ? ['Export OpenAPI', 'Run API tests'].includes(name) : group === 'e2e' ? name === 'Run browser E2E' : !tests.has(name) || ['Run Admin tests', 'Run Shop tests', 'Run Shared tests'].includes(name)))
    .flatMap(step => group === 'quality' && step[0] === 'Build plugin SDK' ? [step, apiBuildStep] : [step])
    .map(([name, commands]) => [name, commands.map(args => name === 'Run API tests' ? [...args, `--shard=${shard}`] : name === 'Run Shop tests' ? args.filter(arg => !localQuickVitestExclusions('shop').includes(arg)) : [...args])]);
  return prepareVerificationSteps(selected);
}

