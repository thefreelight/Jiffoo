import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { builtinManifest, digest, verifyBuiltinFiles } from '../deploy/compose/builtin-inputs.mjs';
import { assertBuiltinPackageEvidence, assertStandardBuildImage } from '../deploy/release/build-context.mjs';

const plugin = 'apps/api/builtin-plugins/example/index.js';
const theme = 'apps/api/builtin-themes/default-shop/theme.json';
const lf = Buffer.from('example\n');
const inputs = { [plugin]: digest(lf), [theme]: digest('{}\n') };

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'jiffoo-builtin-inputs-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function put(path, content) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  put(plugin, lf);
  put(theme, '{}\n');
  put(builtinManifest, JSON.stringify(inputs));
  return { root, put };
}

test('canonical bytes pass; CRLF and unrelated content changes are rejected without rewriting', t => {
  const { root, put } = fixture(t);
  assert.deepEqual(verifyBuiltinFiles(root), inputs);
  for (const change of ['example\r\n', 'modified\n']) {
    put(plugin, change);
    assert.throws(() => verifyBuiltinFiles(root), /Built-in bytes differ/);
    assert.equal(readFileSync(join(root, plugin), 'utf8'), change);
  }
});

test('extra, empty and missing archive inputs are rejected', t => {
  const { root, put } = fixture(t);
  const unexpected = 'apps/api/builtin-plugins/example/unexpected.js';
  put(unexpected, '');
  assert.throws(() => verifyBuiltinFiles(root), /Unexpected built-in source/);
  rmSync(join(root, unexpected));
  mkdirSync(join(root, 'apps/api/builtin-plugins/empty'));
  assert.throws(() => verifyBuiltinFiles(root), /Unexpected empty/);
  rmSync(join(root, 'apps/api/builtin-plugins/empty'), { recursive: true });
  rmSync(join(root, plugin));
  put('apps/api/builtin-plugins/example/known.js', '');
  writeFileSync(join(root, builtinManifest), JSON.stringify({ ...inputs, 'apps/api/builtin-plugins/example/known.js': digest('') }));
  assert.throws(() => verifyBuiltinFiles(root), /Missing built-in source/);
});

test('standard provenance rejects adapted contexts and incomplete or duplicate package identities', () => {
  const context = { kind: 'standard-frozen-git', commit: '1'.repeat(40), sha256: digest('tar'), builtinInputs: inputs };
  const image = { Config: { Labels: { 'org.opencontainers.image.revision': context.commit, 'io.jiffoo.build.context-sha256': context.sha256 } } };
  assertStandardBuildImage(image, context);
  assert.throws(() => assertStandardBuildImage(image, { ...context, kind: 'instance-adapted' }), /requires a frozen Git/);
  assert.throws(() => assertStandardBuildImage(image, { ...context, sha256: digest('adapted tar') }), /does not name/);
  const packages = [
    { type: 'plugin', slug: 'example', version: '1.0.0', sha256: digest('plugin ZIP') },
    { type: 'theme', slug: 'default-shop', version: '1.0.0', sha256: digest('theme ZIP') },
  ];
  assert.deepEqual(assertBuiltinPackageEvidence({ inputs, packages }, context), packages);
  assert.throws(() => assertBuiltinPackageEvidence({ inputs, packages: packages.slice(1) }, context), /Incomplete/);
  assert.throws(() => assertBuiltinPackageEvidence({ inputs, packages: [...packages, packages[0]] }, context), /duplicate/);
});
