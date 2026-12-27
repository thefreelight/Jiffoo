import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertBuiltinPackageEvidence, assertStandardBuildImage, contextSha256, freezeBuildContext } from '../release/build-context.mjs';

const [commit, directory] = process.argv.slice(2);
assert.ok(commit && directory && process.argv.length === 4, 'Usage: node deploy/private/build.mjs FULL_SOURCE_SHA NEW_EVIDENCE_DIRECTORY');
assert.match(commit, /^[a-f0-9]{40}$/);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const evidence = resolve(directory);
const archive = join(evidence, 'frozen-source.tar');

function git(...args) {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8', windowsHide: true });
  if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr);
  return result.stdout;
}

function docker(args, input) {
  return new Promise((done, reject) => {
    const child = spawn('docker', args, { cwd: repo, windowsHide: true, stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let out = '', error = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { error += chunk; });
    child.once('error', reject);
    child.once('close', code => { if (code === 0) done(out); else reject(new Error(error)); });
    if (!input) return;
    const stream = createReadStream(input);
    stream.once('error', reject);
    child.stdin.on('error', error => { if (error.code !== 'EPIPE') reject(error); });
    child.once('close', () => stream.destroy());
    stream.pipe(child.stdin);
  });
}

async function inspect(reference) {
  const [image] = JSON.parse(await docker(['image', 'inspect', reference]));
  assert.equal(image.Os + '/' + image.Architecture, 'linux/amd64', `Unexpected image platform: ${reference}`);
  return image;
}

const version = JSON.parse(git('show', commit + ':package.json')).version.replace(/-opensource$/, '');
assert.match(version, /^\d+\.\d+\.\d+$/);
const compose = git('show', commit + ':deploy/compose/compose.yml');
mkdirSync(evidence);
const context = await freezeBuildContext(commit, archive);
const result = { commit, version, sourceArchiveSha256: context.sha256, context, images: {} };
const tagFor = role => `jiffoo-private-${role}:${version}-${commit.slice(0, 8)}`;

for (const role of ['backend', 'admin', 'shop']) {
  const tag = tagFor(role);
  assert.equal(await contextSha256(archive), context.sha256, 'Frozen build context changed');
  await docker(['build', '--platform', 'linux/amd64', '-f', 'deploy/compose/Dockerfile', '--target', role, '--build-arg', 'REVISION=' + commit, '--build-arg', 'RELEASE_VERSION=' + version, '--build-arg', 'SOURCE_CONTEXT_SHA256=' + context.sha256, '-t', tag, '-'], archive);
  const image = await inspect(tag);
  assertStandardBuildImage(image, context);
  assert.equal(image.Config.Labels['org.opencontainers.image.version'], version);
  assert.equal(image.Config.Labels['io.jiffoo.role'], role);
  result.images[role] = { tag, id: image.Id };
  if (role === 'backend') {
    const raw = await docker(['run', '--rm', '--network', 'none', '--entrypoint', 'node', image.Id, '/app/deploy/compose/builtin-inputs.mjs', 'packages', '/app']);
    result.builtins = assertBuiltinPackageEvidence(JSON.parse(raw), context);
  }
  console.log(role, image.Id);
}
for (const [role, prefix] of Object.entries({ postgres: 'postgres', redis: 'redis', silo: 'pgsty/silo', nginx: 'nginx' })) {
  const pin = compose.match(new RegExp('image: (' + prefix + ':[^\\s]+@sha256:[a-f0-9]{64})'))?.[1];
  assert.ok(pin, `Frozen dependency pin missing: ${role}`);
  try { await docker(['image', 'inspect', pin]); } catch { await docker(['pull', '--platform', 'linux/amd64', pin]); }
  const image = await inspect(pin);
  assert.ok(image.RepoDigests?.some(value => value.split('@')[1] === pin.split('@')[1]));
  const tag = tagFor(role);
  await docker(['image', 'tag', image.Id, tag]);
  result.images[role] = { tag, id: image.Id, upstreamReference: pin };
  console.log(role, image.Id);
}
writeFileSync(join(evidence, 'image-build.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
