import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRelease } from '../release/prepare.mjs';
import { serviceRoles } from '../release/backup.mjs';
import { assertDeployment, assertImage, assertManifest, roles, sha256 } from '../release/identity.mjs';
import { assertBuiltinPackageEvidence, assertStandardBuildImage, freezeBuildContext } from '../release/build-context.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const [buildPath, outputPath] = process.argv.slice(2);
assert.ok(buildPath && outputPath && process.argv.length === 4, 'Usage: node deploy/private/pack.mjs IMAGE_BUILD_JSON OUTPUT_DIRECTORY');
const output = resolve(outputPath);
const build = JSON.parse(readFileSync(resolve(buildPath), 'utf8'));
assert.match(build.commit, /^[a-f0-9]{40}$/);
assert.match(build.version, /^\d+\.\d+\.\d+$/);
assert.match(build.sourceArchiveSha256, /^[a-f0-9]{64}$/);
const stem = `jiffoo-private-${build.version}-${build.commit.slice(0, 12)}-linux-amd64`;
const archive = join(output, stem + '.tar.gz');
const checksum = archive + '.sha256';
assert.ok(!existsSync(archive) && !existsSync(checksum), 'Refusing to overwrite a private package');
mkdirSync(output, { recursive: true });

function command(executable, args, cwd = repo) {
  const result = spawnSync(executable, args, { cwd, encoding: 'utf8', maxBuffer: 12 * 1024 * 1024, windowsHide: true });
  if (result.status !== 0) throw new Error(result.error?.message ?? result.stderr);
  return result.stdout;
}

async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

const work = mkdtempSync(join(tmpdir(), 'jiffoo-private-pack-'));
try {
  const sourceTar = join(work, 'source.tar');
  const context = await freezeBuildContext(build.commit, sourceTar);
  assert.deepEqual(build.context, context, 'Standard private package requires the exact frozen Git context; instance adaptations are separate artifacts');
  assert.equal(context.sha256, build.sourceArchiveSha256, 'Frozen Git archive differs from build evidence');
  const source = join(work, 'source'), root = join(work, stem), release = join(root, 'release'), inspection = join(work, 'inspection');
  for (const path of [source, root, inspection]) mkdirSync(path);
  command('tar', ['-xf', 'source.tar', '-C', 'source'], work);
  assert.equal(JSON.parse(readFileSync(join(source, 'package.json'))).version.replace(/-opensource$/, ''), build.version);
  const compose = readFileSync(join(source, 'deploy/compose/compose.yml'), 'utf8');
  const tags = [];
  for (const role of roles) {
    const entry = build.images[role];
    assert.match(entry.id, /^sha256:[a-f0-9]{64}$/);
    assert.equal(entry.tag, `jiffoo-private-${role}:${build.version}-${build.commit.slice(0, 8)}`);
    const raw = command('docker', ['image', 'inspect', entry.tag]);
    const [actual] = JSON.parse(raw);
    assert.equal(actual.Id, entry.id, `Build image changed: ${role}`);
    if (['backend', 'admin', 'shop'].includes(role)) {
      assertStandardBuildImage(actual, context);
      if (role === 'backend') {
        const packages = command('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'node', actual.Id, '/app/deploy/compose/builtin-inputs.mjs', 'packages', '/app']);
        assert.deepEqual(build.builtins, assertBuiltinPackageEvidence(JSON.parse(packages), context), 'Built-in ZIP identities differ from build evidence');
      }
    } else {
      const prefix = role === 'silo' ? 'pgsty/silo' : role;
      const pin = compose.match(new RegExp('image: (' + prefix + ':[^\\s]+@sha256:[a-f0-9]{64})'))?.[1];
      assert.equal(entry.upstreamReference, pin, `Frozen upstream reference differs: ${role}`);
      assert.ok(actual.RepoDigests.some(value => value.split('@')[1] === pin.split('@')[1]), `Upstream image pin missing: ${role}`);
    }
    writeFileSync(join(inspection, role + '.json'), raw);
    tags.push(entry.tag);
  }

  const manifest = makeRelease({ root: source, output: release, inspections: inspection, commit: build.commit, version: build.version, mode: 'acceptance' });
  const overlay = 'deploy/compose/compose.release.yml';
  const rendered = Buffer.from('services:\n' + Object.entries(serviceRoles).map(([service, role]) =>
    `  ${service}:\n    build: !reset null\n    image: ${manifest.images[role].reference}\n    pull_policy: never\n`).join(''));
  writeFileSync(join(release, overlay), rendered);
  Object.assign(manifest.deployment.find(file => file.path === overlay), { sha256: sha256(rendered), size: rendered.length });
  writeFileSync(join(release, 'release.json'), JSON.stringify(manifest, null, 2) + '\n');
  assertManifest(manifest, build.commit, true);
  assertDeployment(manifest, release);
  for (const role of roles) assertImage(manifest, role, JSON.parse(readFileSync(join(inspection, role + '.json'))));

  const hostScript = join(source, 'deploy/private/private-host.sh');
  assert.ok(!readFileSync(hostScript).includes(0x0d), 'Frozen private host script must have LF line endings');
  for (const file of ['private-host.sh', 'check-compose.mjs']) cpSync(join(source, 'deploy/private', file), join(root, file));
  cpSync(join(source, 'docs/self-hosted-private-install.md'), join(root, 'INSTALL.md'));
  const env = readFileSync(join(release, 'deploy/compose/.env.example'), 'utf8').replace(/^EXTENSION_MARKETPLACE_URL=.*/m, 'EXTENSION_MARKETPLACE_URL=')
    .replace(/^REVISION=.*/m, 'REVISION=' + build.commit);
  writeFileSync(join(root, 'private.env.example'), env);
  writeFileSync(join(root, 'image-identities.json'), JSON.stringify({ ...build, mode: 'local-image-id', platform: 'linux/amd64' }, null, 2) + '\n');

  const images = join(root, 'images.tar');
  process.stdout.write('Saving seven Linux amd64 images...\n');
  command('docker', ['image', 'save', '-o', images, ...tags]);
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/')).sort();
  const hashes = [];
  for (const file of files) hashes.push(`${await hashFile(join(root, file))}  ${file}`);
  writeFileSync(join(root, 'SHA256SUMS'), hashes.join('\n') + '\n');
  process.stdout.write('Compressing private deployment archive...\n');
  const partial = join(work, basename(archive));
  command('tar', ['-czf', basename(partial), stem], work);
  cpSync(partial, archive, { errorOnExist: true, force: false });
  const digest = await hashFile(archive);
  writeFileSync(checksum, `${digest}  ${basename(archive)}\n`, { flag: 'wx' });
  console.log(digest, archive);
} finally {
  rmSync(work, { recursive: true, force: true });
}
