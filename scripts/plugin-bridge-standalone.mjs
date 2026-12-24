import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridge = path.join(root, 'packages/plugin-bridge');
const require = createRequire(import.meta.url);

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function listFiles(directory, prefix = '') {
  const files = [];
  for (const entry of await readdir(path.join(directory, prefix), { withFileTypes: true })) {
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(directory, relative));
    else files.push(relative);
  }
  return files;
}

export async function verifyStandaloneBridge() {
  // Only package-manager subprocesses and a private temporary tree; no services or database.
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'jiffoo-bridge-install with spaces-'));
  const relative = path.relative(root, temporary);
  assert(relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative), 'Temporary directory must be outside the repository');
  const env = { ...process.env };
  delete env.NODE_PATH;
  const run = (entry, args = [], cwd = temporary) => {
    const result = spawnSync(process.execPath, [entry, ...args], { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 180_000, maxBuffer: 16 * 1024 * 1024 });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, `${entry}: ${result.stdout}\n${result.stderr}`);
    return result.stdout;
  };
  try {
    let npm;
    try { npm = path.join(path.dirname(require.resolve('npm/package.json')), 'bin/npm-cli.js'); }
    catch {
      const nodeDirectory = path.dirname(await realpath(process.execPath));
      npm = process.platform === 'win32'
        ? path.join(nodeDirectory, 'node_modules/npm/bin/npm-cli.js')
        : path.join(nodeDirectory, 'npm');
    }
    // 1. The tree builds the bridge and publishes it file by file.
    run(path.join(bridge, 'scripts/build.mjs'), [], root);
    const published = path.join(bridge, 'dist');
    const treeFiles = (await listFiles(published)).sort();
    assert.deepEqual(treeFiles, ['index.d.ts', 'index.js', 'protocol.d.ts', 'protocol.js']);
    const treeBytes = new Map(await Promise.all(treeFiles.map(async name => [name, await readFile(path.join(published, name))])));

    // 2. The package is packed from that tree and installs outside the monorepo.
    const packed = JSON.parse(run(npm, ['pack', bridge, '--json', '--pack-destination', temporary]));
    assert.equal(packed.length, 1);
    assert.equal(packed[0].name, '@jiffoo/plugin-bridge');
    const manifest = JSON.parse(await readFile(path.join(bridge, 'package.json'), 'utf8'));
    assert.equal(packed[0].version, manifest.version);
    assert.match(packed[0].version, /^1\.0\.0-alpha\.\d+$/);
    assert(packed[0].files.every(file => /^(package\.json|dist\/|README\.md$|LICENSE$)/.test(file.path)));
    const tarball = path.join(temporary, packed[0].filename);
    await writeFile(path.join(temporary, 'package.json'), '{"private":true}\n');
    run(npm, ['install', '--no-audit', '--no-fund', '--ignore-scripts', tarball]);
    const installed = path.join(temporary, 'node_modules/@jiffoo/plugin-bridge');

    // 3. The installed bytes are the tree's bytes: the artifact is traceable to a named commit.
    for (const [name, bytes] of treeBytes) {
      const installedBytes = await readFile(path.join(installed, 'dist', name));
      assert.equal(sha256(installedBytes), sha256(bytes), `dist/${name} differs from the tree's build`);
    }
    const installedManifest = JSON.parse(await readFile(path.join(installed, 'package.json'), 'utf8'));
    assert(!JSON.stringify(installedManifest).includes('workspace:'));
    assert.equal(Object.keys(installedManifest.dependencies ?? {}).length, 0);
    assert.equal(Object.keys(installedManifest.devDependencies ?? {}).length, 0);

    // Resolve both public entry points from a normal external consumer.
    const consumer = path.join(temporary, 'consumer.mjs');
    await writeFile(consumer, "export * from '@jiffoo/plugin-bridge';\nexport * as protocol from '@jiffoo/plugin-bridge/protocol';\n");
    const client = await import(pathToFileURL(consumer).href);
    const consumerRequire = createRequire(consumer);
    assert.equal(consumerRequire('@jiffoo/plugin-bridge/package.json').name, installedManifest.name);
    assert.equal(client.protocol.boundedPlain, client.boundedPlain);
    await writeFile(path.join(temporary, 'consumer.mts'), "import { createPluginBridge } from '@jiffoo/plugin-bridge';\nimport { boundedPlain, type Plain } from '@jiffoo/plugin-bridge/protocol';\nconst value: Plain = 'ok'; void [createPluginBridge, boundedPlain(value)];\n");
    run(require.resolve('typescript/bin/tsc'), ['--noEmit', '--strict', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', 'consumer.mts']);
    assert.equal(typeof client.createPluginBridge, 'function');
    assert.equal(typeof client.parseEnvelope, 'function');
    assert.equal(typeof client.boundedPlain, 'function');
    const declarations = await readFile(path.join(installed, 'dist/index.d.ts'), 'utf8');
    assert.match(declarations, /commerce:\s*\{\s*product:\s*\{\s*open:/);
    assert.match(declarations, /variantId:\s*string/);
    assert.match(declarations, /customers:\s*\{\s*open:/);
    assert.match(declarations, /customerId:\s*string/);
    const product = client.parseEnvelope({ channel: 'jiffoo.plugin', version: 1, id: 'product',
      type: 'commerce.product.open', sessionId: 'session', nonce: 'a'.repeat(64), payload: { variantId: 'variant' } });
    assert.equal(product.type, 'commerce.product.open');
    const hello = client.parseEnvelope({ channel: 'jiffoo.plugin', version: 1, id: 'abc', type: 'bridge.hello' });
    assert.equal(hello.type, 'bridge.hello');
    // A message other than the handshake carries the session and a hex nonce.
    assert.equal(client.parseEnvelope({ channel: 'jiffoo.plugin', version: 1, id: 'abc', type: 'context.get', sessionId: 's', nonce: 'z'.repeat(64) }), null);
    assert.equal(client.parseEnvelope({ channel: 'jiffoo.plugin', version: 2, id: 'abc', type: 'bridge.hello' }), null);

    // A dropped pre-load hello must not wait for the 500ms retry.
    const saved = new Map(['window', 'parent', 'location'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
    const handlers = new Map(), messages = [];
    try {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: {
        addEventListener: (name, callback) => handlers.set(name, callback),
        removeEventListener: name => handlers.delete(name),
      } });
      Object.defineProperty(globalThis, 'parent', { configurable: true, value: { postMessage: message => messages.push(message) } });
      Object.defineProperty(globalThis, 'location', { configurable: true, value: { href: 'https://assets.example/frame?shellOrigin=https%3A%2F%2Fshop.example' } });
      const bridge = client.createPluginBridge();
      assert.equal(messages.length, 1);
      handlers.get('load')();
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(messages.length, 2);
      assert(messages.every(message => message.type === 'bridge.hello'));
      handlers.get('pagehide')();
      await assert.rejects(bridge.ready, /Bridge closed/);
      assert.equal(handlers.has('load'), false);
    } finally {
      for (const [key, descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; }
    }

    // 5. The tarball hash is the token a consumer records beside the file.
    console.log(`Standalone bridge: npm pack/install, public ESM entries and declarations, dist bytes equal the tree build, tarball ${sha256(await readFile(tarball))}`);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await verifyStandaloneBridge();
