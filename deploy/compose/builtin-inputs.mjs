import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

export const builtinRoots = ['apps/api/builtin-plugins', 'apps/api/builtin-themes'];
export const builtinManifest = 'deploy/compose/builtin-inputs.json';
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sha256 = /^[a-f0-9]{64}$/;

export function verifyBuiltinInventory(expected, actual) {
  assert.ok(Object.keys(expected).length > 0, 'Empty built-in source inventory');
  for (const name of actual.keys()) {
    assert.ok(Object.hasOwn(expected, name), `Unexpected built-in source: ${name}`);
  }
  for (const [name, hash] of Object.entries(expected)) {
    assert.match(hash, sha256, `Invalid built-in fingerprint: ${name}`);
    assert.ok(actual.has(name), `Missing built-in source: ${name}`);
    assert.equal(digest(actual.get(name)), hash, `Built-in bytes differ: ${name}; use the frozen Git context`);
  }
}

export function verifyBuiltinFiles(root) {
  const expected = JSON.parse(readFileSync(join(root, builtinManifest), 'utf8'));
  const actual = new Map();
  function visit(name) {
    const path = join(root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    assert.ok(stat, `Missing built-in source: ${name}`);
    if (stat.isDirectory()) {
      const children = readdirSync(path);
      assert.ok(children.length > 0, `Unexpected empty built-in directory: ${name}`);
      for (const child of children) visit(`${name}/${child}`);
    } else {
      assert.ok(stat.isFile(), `Unsupported built-in source type: ${name}`);
      actual.set(name, readFileSync(path));
    }
  }
  for (const name of builtinRoots) {
    assert.ok(lstatSync(join(root, name), { throwIfNoEntry: false })?.isDirectory(), `Invalid built-in root: ${name}`);
    visit(name);
  }
  verifyBuiltinInventory(expected, actual);
  return expected;
}

export async function builtinPackageEvidence(root) {
  const inputs = verifyBuiltinFiles(root);
  const require = createRequire(join(root, 'apps/api/package.json'));
  const { packBuiltinPlugin } = require('./dist/core/admin/extension-installer/builtin-package.js');
  const packages = [];
  for (const [index, directory] of builtinRoots.entries()) {
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      if (!entry.isDirectory()) continue;
      const type = index === 0 ? 'plugin' : 'theme';
      const path = join(root, directory, entry.name);
      const manifest = JSON.parse(readFileSync(join(path, type === 'plugin' ? 'manifest.json' : 'theme.json'), 'utf8'));
      assert.equal(manifest.slug, entry.name, `Built-in ${type} slug does not match directory`);
      const { hash } = await packBuiltinPlugin(path);
      packages.push({ type, slug: manifest.slug, version: manifest.version, sha256: hash });
    }
  }
  return { inputs, packages };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, path] = process.argv.slice(2);
  const root = resolve(path ?? '.');
  if (command === 'verify') verifyBuiltinFiles(root);
  else if (command === 'packages') console.log(JSON.stringify(await builtinPackageEvidence(root)));
  else throw new Error('Usage: builtin-inputs.mjs verify|packages [SOURCE_ROOT]');
}
