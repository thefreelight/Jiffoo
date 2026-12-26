import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const [base, candidate, ...extra] = process.argv.slice(2);
const objectId = /^[a-f0-9]{40}$/;

if (!objectId.test(base ?? '') || (candidate && !objectId.test(candidate)) || extra.length) {
  console.error('Usage: node scripts/verify-integration-cf-boundary.mjs MAIN_BASE_SHA [CANDIDATE_TREE_OR_COMMIT_SHA]');
  process.exit(2);
}

const immutablePaths = [
  'apps/cloudflare-native-core-api',
  'apps/bokmoo-downloads',
  'packages/shop-themes',
  'packages/ui',
  'packages/core-api-sdk',
  'packages/theme-api-sdk',
  'packages/plugin-sdk',
  ':(glob)apps/admin/wrangler*',
  ':(glob)apps/shop/wrangler*',
  'apps/admin/open-next.config.ts',
  'apps/shop/open-next.config.ts',
  'apps/admin/cloudflare-entry.ts',
  'apps/shop/cloudflare-entry.ts',
  ':(glob)scripts/cf-pages-build-*.sh',
  '.github/workflows/publish-oss-release-images.yml',
  '.github/workflows/publish-self-hosted-update-feed.yml',
  'install.sh',
];

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
}

function nullSeparated(text) {
  return text.split('\0').filter(Boolean);
}

function manifest(revision, path) {
  const source = revision ? git('show', `${revision}:${path}`) : readFileSync(path, 'utf8');
  return JSON.parse(source);
}

function nativeApiLockImporter(revision) {
  const path = 'pnpm-lock.yaml';
  const source = revision ? git('show', `${revision}:${path}`) : readFileSync(path, 'utf8');
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  const start = lines.indexOf('  apps/cloudflare-native-core-api:');
  if (start < 0) return null;
  const end = lines.findIndex((line, index) => index > start && /^ {0,2}\S/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).join('\n').trimEnd();
}

const changed = nullSeparated(git('diff', '--no-renames', '--name-only', '-z', base, ...(candidate ? [candidate] : []), '--', ...immutablePaths));
const added = candidate ? [] : nullSeparated(git('ls-files', '--others', '--exclude-standard', '-z', '--', ...immutablePaths));
const failures = [...new Set([...changed, ...added])].map(path => `Protected input changed: ${path}`);
const isCloudflareScript = name => name.includes(':cloudflare') || name.startsWith('workers:');

const protectedLock = nativeApiLockImporter(base);
if (!protectedLock || nativeApiLockImporter(candidate) !== protectedLock) {
  failures.push('Cloudflare native API lockfile importer changed: pnpm-lock.yaml');
}

for (const app of ['admin', 'shop']) {
  const path = `apps/${app}/package.json`;
  const original = manifest(base, path);
  const proposed = manifest(candidate, path);
  for (const [name, command] of Object.entries(original.scripts ?? {})) {
    if (isCloudflareScript(name) && proposed.scripts?.[name] !== command) {
      failures.push(`Cloudflare script changed: ${path}#scripts.${name}`);
    }
  }
}

const sharedPath = 'packages/shared/package.json';
const originalShared = manifest(base, sharedPath);
const proposedShared = manifest(candidate, sharedPath);
for (const [key, value] of Object.entries(originalShared.exports ?? {})) {
  if (JSON.stringify(proposedShared.exports?.[key]) !== JSON.stringify(value)) {
    failures.push(`Existing shared export changed: ${key}`);
  }
}

if (failures.length) {
  process.stderr.write(`${failures.join('\n')}\n`);
  process.exitCode = 1;
} else {
  console.log('Cloudflare integration boundary: protected files, deployed scripts, and existing shared exports match main.');
}
