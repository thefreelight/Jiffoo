// Explicitly reviewed tests only. New script tests must be audited for side effects before registration.
export const localScriptTests = new Set([
  'scripts/check-e2e-contexts.test.mjs', 'scripts/backup.test.mjs',
  'scripts/compose-volumes.test.mjs', 'scripts/verify-compose.test.mjs',
  'scripts/visual-compare.test.mjs',
  'scripts/upload-test-storage.test.mjs', 'scripts/upload-test-image-identity.test.mjs',
  'scripts/release-identity.test.mjs', 'scripts/lane-config.test.mjs',
  'scripts/builtin-build-inputs.test.mjs',
  'scripts/notification-receipt-limit.test.mjs',
  'scripts/console-email-privacy.test.mjs',
  'scripts/lane-provision.test.mjs', 'scripts/verify-selection.test.mjs',
  'scripts/storage-secret.test.mjs',
  'scripts/plugin-sdk-standalone.test.mjs',
  'scripts/plugin-bridge-standalone.test.mjs',
  'scripts/plugin-ui-standalone.test.mjs',
  'scripts/module-reachability.test.mjs',
  'scripts/maintenance-proof.test.mjs',
  'scripts/verify-lane-shards.test.mjs',
  'scripts/backend-quality.test.mjs',
  'scripts/architecture-fitness-proposal.test.mjs',
  'scripts/verify-ci.test.mjs',
]);
export const ciOnlyScriptTests = new Set(['scripts/update.test.mjs', 'scripts/local-trial.test.mjs']);
export const ciOnlyVitestWrappers = new Set([
  'apps/shop/tests/availability-http.test.ts',
  'apps/api/tests/core/backup-delivery.test.ts',
  'apps/api/tests/core/compose-delivery.test.ts',
  'apps/api/tests/core/local-trial.test.ts',
  'apps/api/tests/core/release-identity.test.ts',
  'apps/api/tests/core/update-delivery.test.ts',
]);

// These four suites already run from the standalone backend quality check.
export const apiQualitySuites = [
  'tests/core/module-boundary-audit.test.ts',
  'tests/core/tax-request.test.ts',
  'tests/core/checkout-provider-selection.test.ts',
  'tests/core/plugin-migration-gate-cleanup.test.ts',
];

// Reviewed in the database-free config with service URLs removed. All other
// API suites keep the integration setup and serial cleanup by default.
export const apiNoDatabaseSuites = [
  ...apiQualitySuites,
  'tests/contract/api-standards.test.ts',
  'tests/core/advanced-promotion-allocation.test.ts',
  'tests/core/digital-delivery-boundary.test.ts',
  'tests/core/digital-delivery-runtime.test.ts',
  'tests/core/module-state-audit.test.ts',
  'tests/core/version-utils.test.ts',
  'tests/utils/api-version.test.ts',
];

// Exact integration selections audited not to consume either generated
// artifact. New or unknown suites keep both prerequisites.
const apiWithoutGeneratedArtifacts = new Set(['tests/routes/phase4-identity.test.ts']);

export function scopedApiTests(files) {
  const pure = files.filter(file => apiNoDatabaseSuites.includes(file));
  const integration = files.filter(file => !apiNoDatabaseSuites.includes(file));
  return { pure, integration, artifacts: integration.some(file => !apiWithoutGeneratedArtifacts.has(file)) };
}

export function localQuickVitestExclusions(app) {
  const prefix = `apps/${app}/`;
  return [...ciOnlyVitestWrappers].filter(file => file.startsWith(prefix)).map(file => `--exclude=${file.slice(prefix.length)}`);
}

const sdkConsumer = 'scripts/plugin-sdk-standalone.test.mjs';
const bridgeConsumer = 'scripts/plugin-bridge-standalone.test.mjs';
const extensionScopeScripts = new Set([
  sdkConsumer, bridgeConsumer, 'scripts/verify-selection.test.mjs',
  'scripts/module-reachability.test.mjs', 'scripts/architecture-fitness-proposal.test.mjs',
]);

const vitestSuites = [
  ['api', 'apps/api/', /^tests\/(?!e2e\/)[A-Za-z0-9_./-]+\.(?:test|spec)\.ts$/],
  ['admin', 'apps/admin/', /^(?:tests|lib)\/[A-Za-z0-9_./-]+\.test\.tsx?$/],
  ['shop', 'apps/shop/', /^tests\/[A-Za-z0-9_./-]+\.test\.tsx?$/],
  ['shared', 'packages/shared/', /^src\/versioning\/__tests__\/[A-Za-z0-9_./-]+\.test\.ts$/],
];
const applicationScopes = ['api', 'admin', 'shop'];
const vitestScopes = [...applicationScopes, 'shared'];

export function vitestSuitePath(path) {
  for (const [app, prefix, pattern] of vitestSuites) {
    if (path.startsWith(prefix) && pattern.test(path.slice(prefix.length))) return [app, path.slice(prefix.length)];
  }
}

export function parseSelection(args, exists) {
  const selections = args.filter(arg => arg.startsWith('--test-files='));
  const scopeArgs = args.filter(arg => arg.startsWith('--scope='));
  // The diagnostic mode runs exactly the requested selection and never the planner's mandatory
  // suites. It is a diagnosis tool, not a gate, so it is explicit, local and always marked.
  const diagnostic = args.includes('--diagnostic');
  if (diagnostic && !args.includes('--quick')) throw new Error('--diagnostic requires --quick: the diagnostic mode is a local selection mode (pnpm verify:quick --diagnostic ...).');
  if (diagnostic && args.some(arg => arg.startsWith('--shards='))) throw new Error('--diagnostic cannot be combined with --shards=N: the shard mode is the certifying full-suite run.');
  if (selections.length > 1 || (selections.length || scopeArgs.length) && !args.includes('--quick')) throw new Error('Local selection requires --quick and at most one --test-files.');
  const scopes = [...new Set(scopeArgs.flatMap(arg => arg.slice(8).split(',')))];
  if (scopes.some(scope => ![...vitestScopes, 'extensions'].includes(scope))) throw new Error('Unknown verification scope.');
  const extensions = scopes.includes('extensions');
  if (extensions && (scopes.length !== 1 || diagnostic)) {
    throw new Error('The extension package scope cannot be combined with other scopes or diagnostic mode.');
  }
  const files = { api: [], admin: [], shop: [], shared: [], scripts: [] };
  for (const file of selections.length ? selections[0].slice(13).split(',') : []) {
    if (file.split('/').some(part => part === '.' || part === '..') || !exists(file)) throw new Error(`Invalid explicit test file: ${file}`);
    if (extensions && !extensionScopeScripts.has(file)) throw new Error('The extension package scope only runs package verification scripts.');
    if (ciOnlyVitestWrappers.has(file)) throw new Error(`${file} is CI-only and cannot run through local quick verification.`);
    if (/^scripts\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.test\.mjs$/.test(file)) {
      if (ciOnlyScriptTests.has(file)) throw new Error(`${file} is CI-only and cannot run through local quick verification.`);
      if (!localScriptTests.has(file)) throw new Error(`${file} has not been audited for database/container-free local execution.`);
      if (!files.scripts.includes(file)) files.scripts.push(file);
    } else {
      const suite = vitestSuitePath(file);
      if (!suite) throw new Error(`Invalid explicit test file: ${file}`);
      const [app, relativeFile] = suite;
      if (scopes.length && !scopes.includes(app)) throw new Error(`Selected file is outside the requested scope: ${file}`);
      if (!files[app].includes(relativeFile)) files[app].push(relativeFile);
    }
  }
  if (extensions) files.scripts = [...new Set([sdkConsumer, bridgeConsumer, ...files.scripts])];
  if (diagnostic && !scopes.length && !Object.values(files).some(group => group.length)) {
    throw new Error('--diagnostic requires --scope= and/or --test-files=: a diagnostic run without a selection has no meaning.');
  }
  return { scopes, files, explicit: selections.length > 0, diagnostic };
}

// The planner's mandatory suites that a run adds to the requested selection. A certifying run
// adds all of them that the selection does not already name. A diagnostic run adds none of them:
// it prints them instead, so the operator still sees what the certifying gate would cover.
export function mandatoryAdditions(selection, planned) {
  if (selection.diagnostic || selection.scopes.includes('extensions')) return [];
  return planned.filter(({ file }) => {
    const [, app, ...parts] = file.split('/');
    return !selection.files[app].includes(parts.join('/'));
  });
}


export function extensionConsumerTests(changed) {
  const all = changed.some(file => ['pnpm-lock.yaml', 'pnpm-workspace.yaml', 'turbo.json'].includes(file));
  const sdk = all || changed.some(file => /^packages\/(?:plugin-sdk|plugin-bridge|shared)\//.test(file)
    || /^scripts\/plugin-sdk-standalone(?:\.test)?\.mjs$/.test(file));
  const bridge = all || changed.some(file => /^packages\/plugin-bridge\//.test(file)
    || /^scripts\/plugin-bridge-standalone(?:\.test)?\.mjs$/.test(file));
  return [...(sdk ? [sdkConsumer] : []), ...(bridge ? [bridgeConsumer] : [])];
}

export function isExtensionSourceChange(file) {
  return /^packages\/(?:shared|plugin-sdk|plugin-bridge)\/.*\.(?:[cm]?tsx?|json)$/.test(file)
    && !/(?:^|\/)(?:package|tsconfig)\.json$/.test(file);
}

export const orderRuntimeRegressionSuites = [
  'apps/api/tests/routes/advanced-order-runtime.test.ts', 'apps/api/tests/core/advanced-promotion-allocation.test.ts',
  'apps/api/tests/routes/phase4-purchase.test.ts', 'apps/api/tests/routes/phase4-identity.test.ts',
  'apps/api/tests/core/phase4-promotion.test.ts', 'apps/api/tests/core/payment-convergence.test.ts',
  'apps/api/tests/core/payment-provider-concurrency.test.ts', 'apps/api/tests/core/payment-session-confirmation.test.ts',
  'apps/api/tests/routes/payment-webhook-http.test.ts', 'apps/api/tests/routes/payment-verify-auth.test.ts',
  'apps/api/tests/routes/order-state-machine.test.ts', 'apps/api/tests/routes/admin-orders.test.ts',
  'apps/api/tests/routes/admin-order-neighbors.test.ts', 'apps/api/tests/routes/admin-order-export.test.ts',
  'apps/api/tests/routes/admin-order-print.test.ts', 'apps/api/tests/core/order-cache-version-context.test.ts',
  'apps/api/tests/core/event-delivery.test.ts', 'apps/api/tests/core/plugin-migration-gate-cleanup.test.ts',
  'apps/api/tests/routes/plugin-action-authorization.test.ts', 'apps/api/tests/routes/plugin-recovery-http.test.ts',
  'apps/admin/tests/advanced-order-consumers.test.tsx', 'apps/admin/tests/orders-query.test.tsx',
  'apps/admin/tests/order-bulk-print.test.tsx', 'apps/admin/tests/phase4-refund-api.test.tsx',
  'apps/shop/tests/order-payment-resume.test.ts', 'apps/shop/tests/phase4-transaction-views.test.tsx',
  'apps/shop/tests/phase4-api-transport.test.ts', 'apps/shop/tests/payment-return-http.test.ts',
];

function changesOrderRuntime(file) {
  return /^apps\/api\/src\/core\/(?:admin\/order-management|checkout|guest|order|payment|promotion)\//.test(file)
    || ['apps/api/src/core/shared/commerce-clock.ts', 'apps/api/src/core/cache/service.ts'].includes(file)
    || /^apps\/api\/src\/(?:core\/extensions\/(?:host-capabilities\/|runtime\/(?:contract-v1-runtime|plugin-runtime)\.ts)|plugin-host-capabilities\.ts)/.test(file)
    || /^packages\/shared\/(?:contracts\/(?:advanced-order|phase4)|src\/(?:advanced-orders\.ts|events\/registry\.ts|extensions\/contracts\/(?:fulfillment|promotion|payment|refund)-v\d))/.test(file);
}

export function impactFeedback(changed, exists) {
  const files = new Set();
  const unsupported = [];
  for (const file of changed) {
    if (/^docs\/.*\.md$/.test(file)) continue;
    if (exists(file) && !ciOnlyVitestWrappers.has(file) && (vitestSuitePath(file) || localScriptTests.has(file))) {
      files.add(file);
    } else if (exists(file) && changesOrderRuntime(file)) {
      for (const suite of orderRuntimeRegressionSuites) {
        if (!exists(suite)) throw new Error(`Missing order behavior suite: ${suite}`);
        files.add(suite);
      }
    } else {
      unsupported.push(file);
    }
  }
  if (unsupported.length) throw new Error(`No reviewed impact selection for: ${unsupported.join(', ')}. Use an explicit diagnostic selection or the regular gate.`);
  if (!files.size) throw new Error('No test inputs changed for impact feedback.');
  return [...files];
}

export function mandatorySuites(changed, scopes, catalogue, options = {}) {
  const { sharedConsumerApps = ['api', 'admin', 'shop'], sharedSuites = null } = Array.isArray(options)
    ? { sharedConsumerApps: options }
    : options;
  const additions = new Map();
  const add = (file, reason) => {
    if (ciOnlyVitestWrappers.has(file)) return;
    if (!additions.has(file)) additions.set(file, { file, reason });
  };
  // Cross-scope mandatory suites intentionally expand the requested scope.
  // Editing a route test alone does not modify the API contract surface.
  if (changed.some(file => /^apps\/api\/(?!prisma\/|tests\/).*(?:routes?(?:\/|\.ts$)|schemas?(?:\/|\.ts$)|openapi|error.code)/i.test(file))) {
    for (const file of catalogue.filter(file => file.startsWith('apps/api/tests/contract/'))) add(file, 'API contract surface changed');
  }
  if (changed.some(isExtensionSourceChange)) {
    // The reachability of the workspace decides the coverage: a suite that cannot reach the
    // changed module cannot be affected by it. Without that reachability the rule stays
    // conservative and covers every suite of every consumer of the package.
    if (sharedSuites) {
      for (const [file, origin] of sharedSuites) {
        const label = origin.startsWith('packages/shared/') ? 'Shared package' : 'Extension package';
        add(file, `${label} changed; the suite reaches ${origin}`);
      }
    } else {
      for (const file of catalogue.filter(file => sharedConsumerApps.includes(file.split('/')[1]))) add(file, 'Shared package changed; conservative transitive-import coverage');
    }
  }
  if (changed.some(file => file.startsWith('packages/shared/src/versioning/'))) {
    for (const file of catalogue.filter(file => vitestSuitePath(file)?.[0] === 'shared')) {
      add(file, 'Shared versioning changed');
    }
  }
  if (changed.some(file => !file.startsWith('docs/') && /(?:auth|permission|session|account-recovery|admin-removal|user-management|password-reset|rbac)/i.test(file))) {
    for (const file of catalogue.filter(file => /(?:auth|session|account-recovery|admin-removal)/i.test(file))) add(file, 'Authentication or permissions changed');
  }
  if (changed.some(file => /^apps\/api\/prisma\/(?:schema(?:\/|\.)|migrations\/)/.test(file))) {
    for (const file of catalogue.filter(file => /migration/i.test(file))) add(file, 'Prisma schema or migration changed');
  }
  if (changed.some(changesOrderRuntime)) {
    for (const file of orderRuntimeRegressionSuites) if (catalogue.includes(file)) add(file, 'Phase 4 and advanced order runtime invariants');
  }
  return [...additions.values()];
}

// The lines a diagnostic run prints before it starts: the planner's mandatory suites that the
// certifying gate would add, each with its reason, because the reason is why the certifying
// gate is wide.
export function plannedSuiteLines(suites) {
  const reasons = [...new Set(suites.map(suite => suite.reason))];
  return [
    `Certifying gate would also run ${suites.length} planner-mandated suite(s)${reasons.length ? `: ${reasons.join('; ')}` : ''}`,
    ...suites.map(({ file, reason }) => `  Certifying gate would also run: ${file} (${reason})`),
  ];
}

export function quickRequirements(selection) {
  if (selection.scopes.includes('extensions')) return { apps: [], database: false, scriptOnly: true };
  const scriptOnly = selection.explicit && selection.files.scripts.length > 0 && !vitestScopes.some(app => selection.files[app].length) && !selection.scopes.length;
  const selectedApps = vitestScopes.filter(app => selection.files[app].length);
  const fallbackScopes = selection.explicit && selectedApps.length ? selectedApps : applicationScopes;
  const apps = scriptOnly ? [] : [...new Set([...(selection.scopes.length ? selection.scopes : fallbackScopes), ...vitestScopes.filter(app => selection.files[app].length)])];
  const shopFiles = selection.files.shop;
  const runsShop = apps.includes('shop') && (!selection.explicit || shopFiles.length > 0);
  const includesShopSuite = file => runsShop && (!selection.explicit || shopFiles.includes(file));
  const shopBuild = ['tests/error-semantics-http.test.ts', 'tests/payment-return-http.test.ts', 'tests/availability-http.test.ts'].some(includesShopSuite);
  const runsApi = apps.includes('api') && (!selection.explicit || scopedApiTests(selection.files.api).integration.length > 0);
  return { apps, database: runsApi || includesShopSuite('tests/error-semantics-http.test.ts'), scriptOnly, ...(shopBuild ? { shopBuild: true } : {}) };
}

