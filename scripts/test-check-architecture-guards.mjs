#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runArchitectureGuards } from './check-architecture-guards.mjs';

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jiffoo-arch-guards-'));
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'packages/shared/src/domain'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'apps/cloudflare-native-core-api/src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'jiffoo' }));
  fs.writeFileSync(path.join(dir, 'packages/shared/package.json'), JSON.stringify({ name: 'shared' }));
  fs.writeFileSync(
    path.join(dir, 'apps/cloudflare-native-core-api/package.json'),
    JSON.stringify({ name: '@jiffoo/cloudflare-native-core-api' }),
  );
  fs.writeFileSync(
    path.join(dir, 'apps/cloudflare-native-core-api/src/index.ts'),
    'export async function scheduled() { return runNamedScheduledJobs([], {}); }\n',
  );
  fs.writeFileSync(
    path.join(dir, '.github/workflows/pr-quality-gates.yml'),
    [
      'pnpm --filter shared build',
      'pnpm --filter @jiffoo/cloudflare-native-core-api test',
      'npx vitest run tests/',
    ].join('\n'),
  );
  return dir;
}

// 1. Clean baseline passes
{
  const repo = makeTempRepo();
  try {
    assert.deepEqual(runArchitectureGuards(repo), []);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

// 2. Detects invalid pnpm --filter package name
{
  const repo = makeTempRepo();
  try {
    fs.appendFileSync(
      path.join(repo, '.github/workflows/pr-quality-gates.yml'),
      '\npnpm --filter @jiffoo/non-existent-pkg build\n',
    );
    const violations = runArchitectureGuards(repo);
    assert.ok(violations.some((v) => v.includes('[ci-filter]') && v.includes('@jiffoo/non-existent-pkg')));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

// 3. Detects positional Promise.allSettled destructuring in cf-native index.ts
{
  const repo = makeTempRepo();
  try {
    fs.writeFileSync(
      path.join(repo, 'apps/cloudflare-native-core-api/src/index.ts'),
      'export async function scheduled() { const [a, b] = await Promise.allSettled([]); return [a, b]; }\n',
    );
    const violations = runArchitectureGuards(repo);
    assert.ok(violations.some((v) => v.includes('[named-cron]')));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

// 4. Detects forbidden Node/runtime-bound imports in packages/shared/src/domain
{
  const repo = makeTempRepo();
  try {
    fs.writeFileSync(
      path.join(repo, 'packages/shared/src/domain/bad.ts'),
      "import fs from 'node:fs';\nexport const x = fs;\n",
    );
    const violations = runArchitectureGuards(repo);
    assert.ok(violations.some((v) => v.includes('[pure-domain]') && v.includes('node:fs')));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

// 5. Detects duplicated canonical domain file outside packages/shared/src/domain
{
  const repo = makeTempRepo();
  try {
    fs.writeFileSync(
      path.join(repo, 'apps/cloudflare-native-core-api/src/traffic-core.ts'),
      'export const dup = true;\n',
    );
    const violations = runArchitectureGuards(repo);
    assert.ok(violations.some((v) => v.includes('[no-domain-duplicates]') && v.includes('traffic-core.ts')));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

// 6. Detects duplicate ADMIN_PERMISSIONS table outside packages/shared/src/domain/rbac
{
  const repo = makeTempRepo();
  try {
    fs.writeFileSync(
      path.join(repo, 'apps/cloudflare-native-core-api/src/custom-rbac.ts'),
      'export const ADMIN_PERMISSIONS = { DASHBOARD_READ: "dashboard.read" } as const;\n',
    );
    const violations = runArchitectureGuards(repo);
    assert.ok(violations.some((v) => v.includes('[rbac-ssot]') && v.includes('custom-rbac.ts')));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

// 7. A native plugin module's relative import of a framework path that does not exist fails the guard
//    (the v1.0.181 shape: a listed module imports '../../../native-rbac' after the file moved away)
{
  const repo = makeTempRepo();
  try {
    const modules = path.join(repo, 'apps/cloudflare-native-core-api/src/native-modules');
    fs.mkdirSync(path.join(modules, 'demo/native'), { recursive: true });
    fs.writeFileSync(
      path.join(modules, 'demo/native/index.ts'),
      "import { ADMIN_PERMISSIONS } from '../../../native-rbac';\nexport const x = ADMIN_PERMISSIONS;\n",
    );
    const violations = runArchitectureGuards(repo);
    assert.ok(
      violations.some(
        (v) => v.includes('[native-module-contract]') && v.includes('native-modules/demo/native/index.ts') && v.includes('../../../native-rbac'),
      ),
      `expected the missing framework path to be reported, got: ${violations.join('; ')}`,
    );
    // the same import resolves once a forwarder directory answers that path, and the forwarder itself passes
    const forwarder = path.join(repo, 'apps/cloudflare-native-core-api/src/native-rbac');
    fs.mkdirSync(path.join(repo, 'packages/shared/src/domain/rbac'), { recursive: true });
    fs.mkdirSync(forwarder);
    fs.writeFileSync(
      path.join(forwarder, 'index.ts'),
      "export * from '../../../../packages/shared/src/domain/rbac';\n",
    );
    assert.deepEqual(runArchitectureGuards(repo), []);
    // a forwarder that keeps a copy of a table, or a second file, is refused
    fs.writeFileSync(path.join(forwarder, 'index.ts'), "export const ADMIN_PERMISSIONS = {};\nexport * from '../../../../packages/shared/src/domain/rbac';\n");
    assert.ok(runArchitectureGuards(repo).some((v) => v.includes('[native-module-contract]') && v.includes('src/native-rbac')));
    fs.writeFileSync(path.join(forwarder, 'index.ts'), "export * from '../../../../packages/shared/src/domain/rbac';\n");
    fs.writeFileSync(path.join(forwarder, 'extra.ts'), 'export const y = 1;\n');
    assert.ok(runArchitectureGuards(repo).some((v) => v.includes('[native-module-contract]') && v.includes('src/native-rbac')));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
}

// 8. Real repository passes
{
  const realViolations = runArchitectureGuards();
  assert.deepEqual(realViolations, [], `Expected 0 violations in repo, got: ${realViolations.join('; ')}`);
}

console.log('All check-architecture-guards tests passed.');
