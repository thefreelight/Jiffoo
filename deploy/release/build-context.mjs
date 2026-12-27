import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, openSync, closeSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtinManifest, builtinRoots, verifyBuiltinInventory } from '../compose/builtin-inputs.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const kind = 'standard-frozen-git';
const sourceLabel = 'io.jiffoo.build.context-sha256';

function git(args, cwd = repo) {
  return execFileSync('git', args, { cwd, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
}

export async function contextSha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function freezeBuildContext(commit, path, cwd = repo) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.equal(git(['cat-file', '-t', commit], cwd).toString().trim(), 'commit');
  const tree = git(['rev-parse', `${commit}^{tree}`], cwd).toString().trim();
  const inputs = JSON.parse(git(['cat-file', 'blob', `${commit}:${builtinManifest}`], cwd));
  const actual = new Map();
  for (const entry of git(['ls-tree', '-r', '-z', commit, '--', ...builtinRoots], cwd).toString().split('\0').filter(Boolean)) {
    const [object, name] = entry.split('\t');
    const [mode, type, id] = object.split(' ');
    assert.ok(mode === '100644' && type === 'blob', `Unsupported built-in Git entry: ${name}`);
    actual.set(name, git(['cat-file', 'blob', id], cwd));
  }
  verifyBuiltinInventory(inputs, actual);
  const fd = openSync(path, 'wx');
  try {
    execFileSync('git', ['-c', 'tar.umask=0002', 'archive', '--format=tar', commit], { cwd, stdio: ['ignore', fd, 'pipe'], windowsHide: true });
  } finally {
    closeSync(fd);
  }
  return { kind, commit, tree, sha256: await contextSha256(path), builtinInputs: inputs };
}

export function assertStandardBuildImage(image, context) {
  assert.equal(context.kind, kind, 'Standard release requires a frozen Git build context');
  assert.match(context.sha256, /^[a-f0-9]{64}$/);
  assert.equal(image.Config.Labels['org.opencontainers.image.revision'], context.commit);
  assert.equal(image.Config.Labels[sourceLabel], context.sha256, 'Image does not name the verified standard build context');
}

export function assertBuiltinPackageEvidence(evidence, context) {
  assert.deepEqual(evidence.inputs, context.builtinInputs, 'Image built-in input inventory differs from frozen Git');
  const paths = new Set(Object.keys(context.builtinInputs).flatMap(path => {
    const m = /^apps\/api\/builtin-(plugins|themes)\/([^/]+)\//.exec(path);
    return m ? [`${m[1].slice(0, -1)}/${m[2]}`] : [];
  }));
  for (const { type, slug, version, sha256 } of evidence.packages) {
    assert.ok(paths.delete(`${type}/${slug}`), `Unexpected or duplicate built-in package: ${slug}`);
    assert.match(version, /^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/);
    assert.match(sha256, /^[a-f0-9]{64}$/);
  }
  assert.equal(paths.size, 0, 'Incomplete built-in package evidence');
  return evidence.packages;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'freeze' && args.length === 2) {
    console.log(JSON.stringify(await freezeBuildContext(args[0], resolve(args[1]))));
  } else if (command === 'verify-image' && args.length === 2) {
    const [context, image] = args.map(path => JSON.parse(readFileSync(path, 'utf8')));
    assertStandardBuildImage(image[0], context);
  } else if (command === 'verify-packages' && args.length === 2) {
    const [context, evidence] = args.map(path => JSON.parse(readFileSync(path, 'utf8')));
    console.log(JSON.stringify(assertBuiltinPackageEvidence(evidence, context)));
  } else {
    throw new Error('Usage: build-context.mjs freeze COMMIT NEW_TAR | verify-image CONTEXT_JSON INSPECT_JSON | verify-packages CONTEXT_JSON BUILTIN_JSON');
  }
}
