import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPilotBoundaries, compareBoundaryBaseline, findBoundaryViolations } from './architecture-fitness.mjs';

const readJson = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const policy = readJson('./architecture-fitness-policy.json');
const baseline = readJson('./architecture-fitness-baseline.json');

function fixture(t) {
  const api = mkdtempSync(path.join(tmpdir(), 'jiffoo-module-fitness-'));
  t.after(() => rmSync(api, { recursive: true, force: true }));
  const source = (name, code) => {
    const file = path.join(api, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, code);
  };
  source('tsconfig.json', JSON.stringify({ compilerOptions: {
    baseUrl: '.', paths: { '@/*': ['src/*'], 'hidden-catalog': ['src/core/product/service.ts'] },
  }, include: ['src/**/*.ts'] }));
  for (const name of ['checkout', 'product']) {
    const at = 'src/core/' + name + '/';
    source(at + 'service.ts', 'export const value = 1; export const extra = 2;');
    source(at + 'index.ts', "export { value } from './service';");
    source(at + 'contracts.ts', 'export type Input = string;');
    source(at + 'routes.ts', 'export const route = 1;');
  }
  for (const file of new Set(Object.entries(policy.runtimeIsolation).flatMap(([root, blocked]) => [root, ...blocked]))) {
    source(file.endsWith('/') ? file + 'service.ts' : file, 'export type Shape = string; export const run = () => undefined;');
  }
  return { api, source };
}

const noExceptions = { exceptions: [] };
const rules = api => findBoundaryViolations(api, policy).map(item => item.rule).sort();

test('Runtime owns plugin database calls and cannot load Installer implementations', t => {
  const { api, source } = fixture(t);
  source('src/core/admin/extension-installer/plugin-database.ts', 'export const invoke = () => undefined;');
  source('src/core/extensions/runtime/plugin-database.ts', 'export const invoke = () => undefined;');
  source('src/core/extensions/runtime/plugin-runtime.ts', "import { invoke } from './plugin-database'; export const validate = () => invoke();");
  source('src/core/extensions/runtime/contract-v1-runtime.ts', "export const bind = () => import('./plugin-database.js');");
  source('src/core/admin/extension-installer/plugin-fs-installer.ts', "import { validate } from '@/core/extensions/runtime/plugin-runtime'; validate();");
  assert.equal(checkPilotBoundaries(api, policy, noExceptions), 0);

  source('src/core/extensions/runtime/plugin-runtime.ts', "import { invoke } from '@/core/admin/extension-installer/plugin-database'; export const validate = () => invoke();");
  source('src/core/extensions/runtime/contract-v1-runtime.ts', "export const bind = () => import('../../admin/extension-installer/plugin-database.js');");
  source('src/core/admin/extension-installer/payment-webhook-wire.ts', 'export const wire = 1;');
  source('src/core/extensions/runtime/accidental.ts', [
    "import { wire } from '../../admin/extension-installer/payment-webhook-wire';",
    'void import(dynamicPath);',
  ].join('\n'));
  assert.deepEqual(rules(api), ['unapproved-domain-entry', 'unapproved-domain-entry', 'unapproved-domain-entry', 'undeclared-dynamic-target']);
});

test('Payment uses the Order boundary and the Order boundary does not load Payment or Order orchestration', t => {
  const { api, source } = fixture(t);
  source('src/core/payment/session.ts', "import { run } from '../order/payment-boundary'; run();");
  assert.equal(checkPilotBoundaries(api, policy, noExceptions), 0);
  source('src/core/payment/reconciliation.ts', "void import('@/core/order/service'); tx.order.findUnique({}); tx['orderStatusHistory'].create({}); tx.payment.update({});");
  source('src/core/order/payment-boundary.ts', "export { run } from './helper';");
  source('src/core/order/helper.ts', "export { run } from '../payment/service';");
  const violations = findBoundaryViolations(api, policy);
  assert.deepEqual(violations.map(x => x.rule).sort(), [
    'forbidden-runtime-path', 'foreign-domain-delegate', 'foreign-domain-delegate', 'unapproved-domain-entry',
  ]);
  assert.deepEqual(violations.find(x => x.rule === 'forbidden-runtime-path').dependencyPath, [
    'src/core/order/payment-boundary.ts', 'src/core/order/helper.ts', 'src/core/payment/service.ts',
  ]);
});

test('the API has exactly the reviewed Checkout and Catalog exceptions', t => {
  const api = fileURLToPath(new URL('../apps/api/', import.meta.url));
  t.diagnostic('Active binding-level exceptions: ' + checkPilotBoundaries(api, policy, baseline));
});

test('composition can use shared facilities without introducing a reverse runtime dependency', t => {
  const { api, source } = fixture(t);
  source('src/server.ts', "import { run } from './host-bootstrap'; run(); export type Shape = string;");
  source('src/host-bootstrap.ts', "import type { Shape } from './server'; import { run } from './helper'; export { run };");
  source('src/helper.ts', 'export const run = () => undefined;');
  source('src/worker-events.ts', "import { run } from './infra/events/core-subscribers'; run();");
  assert.equal(checkPilotBoundaries(api, policy, noExceptions), 0);
  source('src/helper.ts', "export const run = () => import('@/worker-runtime');");
  source('src/infra/events/delivery.ts', "import { run } from './adapter'; run();");
  source('src/infra/events/adapter.ts', "export { run } from './core-subscribers';");
  source('src/infra/core-process.ts', "import { run } from '../core/storage/completed-plugin-markers'; run();");
  const findings = findBoundaryViolations(api, policy).filter(x => x.rule === 'forbidden-runtime-path');
  assert.deepEqual(findings.map(x => x.dependencyPath), [
    ['src/host-bootstrap.ts', 'src/helper.ts', 'src/worker-runtime.ts'],
    ['src/infra/core-process.ts', 'src/core/storage/completed-plugin-markers.ts'],
    ['src/infra/events/delivery.ts', 'src/infra/events/adapter.ts', 'src/infra/events/core-subscribers.ts'],
  ]);
});

test('public runtime and type-contract imports pass, including authorized HTTP composition', t => {
  const { api, source } = fixture(t);
  source('src/core/checkout/use.ts', "import { value } from '@/core/product'; import type { Input } from '@/core/product/contracts'; export type Customers = Input;");
  source('src/core/product/use.ts', "type Input = import('../checkout/contracts').Input; type Slot = typeof import('../checkout').value;");
  source('src/routes/v1/index.ts', "import { route } from '@/core/checkout/routes';");
  assert.equal(checkPilotBoundaries(api, policy, noExceptions), 0);
});

test('resolved ownership rejects private alias targets, relative type imports and literal dynamic imports', t => {
  const { api, source } = fixture(t);
  source('src/core/checkout/use.ts', "import { value } from 'hidden-catalog'; import type { extra } from '../product/service'; void import('../product/service.js');");
  source('src/core/order/use.ts', "import { route } from '../product/routes';");
  const findings = findBoundaryViolations(api, policy);
  assert.deepEqual(findings.map(item => item.rule), Array(4).fill('private-entry'));
  assert.equal(findings.find(item => item.specifier === 'hidden-catalog').target, 'src/core/product/service.ts');
  assert.throws(() => checkPilotBoundaries(api, policy, noExceptions), /private-entry/);
});

test('Catalog cannot depend on Checkout at runtime, including mixed imports and import equals', t => {
  const { api, source } = fixture(t);
  source('src/core/product/use.ts', "import { type Missing, value } from '../checkout'; import Checkout = require('../checkout');");
  assert.deepEqual(rules(api), ['runtime-direction', 'runtime-direction']);
});

test('direct, local-binding and CommonJS implementation re-exports fail while explicit type forwarding passes', t => {
  const { api, source } = fixture(t);
  source('src/core/checkout/use.ts', [
    "export * from '../product';",
    "import { value } from '../product'; const local = value; export { local };",
    "const { value: another } = require('../product'); export { another };",
    "const outside = require('../product'); module.exports = { ...outside };",
    "export type { Input } from '../product/contracts';",
  ].join('\n'));
  assert.deepEqual(rules(api), Array(4).fill('implementation-reexport'));
});

test('dynamic targets and contract side effects fail only within the pilot', t => {
  const { api, source } = fixture(t);
  source('src/core/checkout/contracts.ts', "export type Input = string; const shadow = 'runtime';");
  source('src/core/checkout/use.ts', "void import(target); require(moduleName);");
  source('src/core/catalog-experimental/use.ts', "void import(target); require(moduleName);");
  source('src/core/order/use.ts', "const x = require(moduleName); export { x };");
  assert.deepEqual(rules(api), ['contract-runtime', 'undeclared-dynamic-target', 'undeclared-dynamic-target']);
});

test('a real exception is counted per binding, rejects extensions and becomes stale when fixed', t => {
  const { api, source } = fixture(t);
  const file = 'src/core/order/use.ts';
  source(file, "import { value } from '../product/service';");
  const [{ line, column, ...violation }] = findBoundaryViolations(api, policy);
  const fixtureBaseline = { exceptions: [{ ...violation, count: 1, owner: 'Order', reason: 'Original dependency', closeWhen: 'Use the Catalog public entry' }] };
  assert.equal(checkPilotBoundaries(api, policy, fixtureBaseline), 1);
  assert.throws(() => compareBoundaryBaseline([], { exceptions: [{ ...fixtureBaseline.exceptions[0], owner: '' }] }), /Invalid boundary exception/);
  source(file, "import { value, extra } from '../product/service'; import { value as alias } from '../product/service';");
  const added = compareBoundaryBaseline(findBoundaryViolations(api, policy), fixtureBaseline);
  assert.deepEqual(added.unexpected.map(item => item.binding), ['extra', 'value']);
  source(file, "import { value } from '../product';");
  const fixed = compareBoundaryBaseline(findBoundaryViolations(api, policy), fixtureBaseline);
  assert.equal(fixed.unexpected.length, 0);
  assert.equal(fixed.stale[0].owner, 'Order');
  assert.throws(() => checkPilotBoundaries(api, policy, fixtureBaseline), /stale/);
  assert.equal(checkPilotBoundaries(api, policy, noExceptions), 0);
});
