import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertDeployment, assertManifest, deploymentFiles } from '../deploy/release/identity.mjs';

const checksumFile = 'SHA256SUMS';
const members = [
  'INSTALL.md', 'check-compose.mjs', 'image-identities.json', 'images.tar',
  'private-host.sh', 'private.env.example', 'release/release.json',
  ...deploymentFiles.map(name => `release/${name}`),
].sort();
const allowedFiles = new Set([...members, checksumFile]);
const allowedDirectories = new Set(members.flatMap(name => {
  const parts = name.split('/');
  return parts.slice(1).map((_, index) => parts.slice(0, index + 1).join('/'));
}));

function inventory(directory) {
  if (!lstatSync(directory).isDirectory()) throw new Error('Bundle root must be a regular directory');
  const seen = new Set();
  function walk(prefix) {
    for (const entry of readdirSync(join(directory, prefix), { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const stat = lstatSync(join(directory, relative));
      if (stat.isDirectory() && allowedDirectories.has(relative)) walk(relative);
      else if (stat.isFile() && stat.nlink === 1 && allowedFiles.has(relative)) seen.add(relative);
      else throw new Error('Unexpected or non-regular bundle member');
    }
  }
  walk('');
  if (seen.size !== allowedFiles.size) throw new Error('Incomplete bundle inventory');
}

function readSmallFile(filename, maximumBytes) {
  if (lstatSync(filename).size > maximumBytes) throw new Error('Bundle metadata exceeds its size limit');
  return readFileSync(filename, 'utf8');
}

function checksums(text) {
  const values = new Map();
  for (const line of text.replace(/\r?\n$/, '').split(/\r?\n/)) {
    const row = /^([a-f0-9]{64})  ([A-Za-z0-9_./-]+)$/.exec(line);
    if (!row || row[2] === checksumFile || !allowedFiles.has(row[2]) || values.has(row[2])) {
      throw new Error('Invalid checksum inventory');
    }
    values.set(row[2], row[1]);
  }
  if (values.size !== members.length) throw new Error('Incomplete checksum inventory');
  return values;
}

/** Check a clean, already extracted private bundle without loading images or changing it. */
export async function checkPrivateBundleInventory(directory, commit) {
  if (!/^[a-f0-9]{40}$/.test(commit ?? '')) throw new Error('Expected a full source commit');
  const root = resolve(directory);
  inventory(root);
  const expected = checksums(readSmallFile(join(root, checksumFile), 64 * 1024));
  try {
    const release = join(root, 'release');
    const manifest = JSON.parse(readSmallFile(join(release, 'release.json'), 256 * 1024));
    assertManifest(manifest, commit, true);
    assertDeployment(manifest, release);
  } catch {
    throw new Error('Invalid private release metadata or deployment files');
  }
  for (const member of members) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(join(root, member))) hash.update(chunk);
    if (hash.digest('hex') !== expected.get(member)) throw new Error('Bundle member checksum mismatch');
  }
  return { commit, checkedMembers: members.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 4) throw new Error('Usage: node scripts/check-private-bundle-inventory.mjs EXTRACTED_BUNDLE FULL_SOURCE_SHA');
    const result = await checkPrivateBundleInventory(process.argv[2], process.argv[3]);
    console.log(`Private bundle inventory passed: ${result.checkedMembers} checksum members for ${result.commit}`);
  } catch (error) {
    const message = error.code ? 'Could not read the private bundle' : error.message;
    console.error(message);
    process.exitCode = 1;
  }
}
