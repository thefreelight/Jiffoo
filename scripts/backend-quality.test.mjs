import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { ESLint } from 'eslint';
import ts from 'typescript';
import { checkPilotBoundaries } from './architecture-fitness.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const api = join(root, 'apps/api');
const baseline = JSON.parse(readFileSync(new URL('./api-lint-baseline.json', import.meta.url), 'utf8'));

test('Tax capability callers compile against the shared method, input and output types', () => {
  const configPath = join(api, 'tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  assert.equal(config.error, undefined);
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, api);
  const file = join(api, 'tests/types/tax-invocation.ts');
  const program = ts.createProgram([file], { ...options, noEmit: true, strictNullChecks: true, rootDir: api });
  const source = program.getSourceFile(file);
  assert.ok(source);
  const errors = [...program.getSyntacticDiagnostics(source), ...program.getSemanticDiagnostics(source)];
  assert.deepEqual(errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, ' ')), []);
});

test('Commerce, Order/Payment, extension runtime, host startup and event delivery respect the reviewed boundaries', t => {
  const readJson = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
  const count = checkPilotBoundaries(api, readJson('./architecture-fitness-policy.json'), readJson('./architecture-fitness-baseline.json'));
  t.diagnostic('Active binding-level exceptions: ' + count);
});

test('API lint has no new errors and every exception is still needed', async t => {
  const eslint = new ESLint({ cwd: root, cache: false });
  const counts = new Map();
  const key = (file, rule, messageId, context) => JSON.stringify([file, rule, messageId, context]);
  function add(id, delta) { counts.set(id, (counts.get(id) ?? 0) + delta); }

  for (const [file, exceptions] of Object.entries(baseline.exceptions)) {
    for (const { rule, messageId, context } of exceptions) add(key(file, rule, messageId, context), -1);
  }
  const results = await eslint.lintFiles(['apps/api/src/**/*.ts']);
  let errors = 0;
  let warnings = 0;
  for (const result of results) {
    warnings += result.warningCount;
    if (!result.errorCount) continue;
    const file = relative(root, result.filePath).replaceAll('\\', '/');
    const lines = readFileSync(result.filePath, 'utf8').split(/\r?\n/);
    for (const { severity, ruleId, messageId, line } of result.messages) {
      if (severity !== 2) continue;
      errors++;
      add(key(file, ruleId, messageId, lines.slice(line - 2, line + 1).map(text => text.trim())), 1);
      t.diagnostic(`Lint error: ${file}:${line} ${ruleId ?? 'parser'}`);
    }
  }
  t.diagnostic(`API lint: ${results.length} files, ${errors} recorded errors and ${warnings} warnings`);
  assert.deepEqual([...counts].filter(([, count]) => count !== 0), [], 'New errors (positive) or stale baseline entries (negative)');
});

function valueImports(file) {
  const source = ts.createSourceFile(file, readFileSync(join(api, 'src', file), 'utf8'), ts.ScriptTarget.Latest, true);
  const imports = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly) imports.push(node.moduleSpecifier.getText(source).slice(1, -1));
    if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier) imports.push(node.moduleSpecifier.getText(source).slice(1, -1));
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require')) {
      assert.ok(node.arguments[0] && ts.isStringLiteral(node.arguments[0]), `Computed import in ${file}`);
      imports.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...new Set(imports)].sort();
}

test('Plugin registry freshness no longer routes runtime reads through Admin lifecycle implementations', () => {
  const imports = valueImports('core/extensions/runtime/plugin-runtime.ts');
  assert.ok(imports.includes('./runtime-registry'));
  assert.ok(imports.includes('./registry-refresh'));
  assert.ok(!imports.some(name => /admin\/plugin-management|admin\/extension-installer\/plugin-registry-freshness|admin\/extension-installer\/plugin-reconciliation/.test(name)));
  assert.ok(!valueImports('core/extensions/runtime/registry-refresh.ts').some(name => name.includes('plugin-runtime') || name.includes('/admin/')));
  assert.ok(!valueImports('core/extensions/runtime/runtime-registry.ts').some(name => name.includes('/admin/')));
});

test('Outbox producers use only pure subscription metadata and the Worker owns the handler binding', () => {
  assert.deepEqual(valueImports('infra/events/emit.ts'), ['./core-subscriptions', '@jiffoo/shared', 'node:crypto']);
  assert.deepEqual(valueImports('infra/events/core-subscriptions.ts'), []);
  assert.ok(valueImports('worker-events.ts').includes('@/infra/events/core-subscribers'));
  assert.ok(!valueImports('infra/events/delivery.ts').some(name => name.includes('core-subscribers')));
});

test('Module boundaries, checkout, Tax and lease cleanup checks run without database setup', t => {
  const require = createRequire(join(api, 'package.json'));
  const vitest = join(dirname(require.resolve('vitest/package.json')), 'vitest.mjs');
  const env = { ...process.env, VITEST_MAX_WORKERS: '1' };
  for (const name of ['DATABASE_URL', 'DATABASE_URL_TEST', 'REDIS_URL', 'REDIS_URL_TEST']) delete env[name];
  const output = execFileSync(process.execPath, [
    vitest, 'run', '--config', 'vitest.nodb.config.ts',
    'tests/core/module-boundary-audit.test.ts',
    'tests/core/tax-request.test.ts',
    'tests/core/checkout-provider-selection.test.ts',
    'tests/core/plugin-migration-gate-cleanup.test.ts',
  ], { cwd: api, env, encoding: 'utf8', timeout: 120_000 });
  t.diagnostic(output.trim());
});
