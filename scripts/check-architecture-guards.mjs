#!/usr/bin/env node
/**
 * Enforceable Architecture Guards for Jiffoo OSS Core.
 *
 * Converts settled engineering invariants into fast, zero-dependency static
 * checks so CI fails immediately if regressions are reintroduced:
 *   1. PR Quality Gates `pnpm --filter` targets must match real workspace packages.
 *   2. PR Quality Gates must test BOTH backends (`apps/api` and `@jiffoo/cloudflare-native-core-api`).
 *   3. Cloudflare Native scheduled jobs must use named registration, never positional tuple destructuring.
 *   4. Runtime-neutral shared domain modules (`packages/shared/src/domain/**`) must remain
 *      free of Node.js built-ins, Prisma, Fastify, or Axios so they run in Workers, Node, and browsers.
 *   5. Tracked monolith hotspots must not exceed their ratcheted line-count ceilings.
 *   6. Canonical shared domain modules must not be duplicated in apps or themes.
 *   7. Admin RBAC role/permission tables must have a single source of truth.
 *   8. Every framework path a native plugin module imports by relative path must exist in the core app, and
 *      a forwarder kept for those modules must forward and nothing else.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FORBIDDEN_DOMAIN_IMPORT_PATTERNS = [
  /^node:/,
  /^(fs|path|crypto|http|https|os|child_process|net|tls|stream|buffer|util|url|zlib|dns|worker_threads)(\/|$)/,
  /^(@prisma\/client|prisma|fastify|axios)(\/|$)/,
];

/**
 * Ratcheted line ceilings for known architectural hotspots.
 * Lower these numbers whenever a module is decomposed further; never raise them.
 */
export const LINE_CEILINGS = Object.freeze({
  'apps/cloudflare-native-core-api/src/index.ts': 560,
  'apps/admin/lib/api.ts': 60,
  'apps/admin/lib/hooks/use-api.ts': 60,
});

function walkFiles(dir, predicate, results = []) {
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.next') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, results);
    } else if (predicate(full)) {
      results.push(full);
    }
  }
  return results;
}

export function collectWorkspacePackageNames(rootDir) {
  const names = new Set();
  const candidates = [
    path.join(rootDir, 'package.json'),
    ...walkFiles(path.join(rootDir, 'apps'), (f) => path.basename(f) === 'package.json'),
    ...walkFiles(path.join(rootDir, 'packages'), (f) => path.basename(f) === 'package.json'),
  ];
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      const pkg = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (typeof pkg.name === 'string' && pkg.name.trim()) {
        names.add(pkg.name.trim());
      }
    } catch {
      // Ignore malformed package.json here; other checks handle JSON syntax.
    }
  }
  return names;
}

export function extractImportSpecifiers(source) {
  const specifiers = [];
  const regex = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)/g;
  let match;
  while ((match = regex.exec(source)) !== null) {
    const spec = match[1] || match[2];
    if (spec) specifiers.push(spec);
  }
  return specifiers;
}

export function runArchitectureGuards(rootDir = DEFAULT_ROOT) {
  const violations = [];

  // Guard 1 & 2: PR Quality Gates workflow integrity
  const workflowRel = '.github/workflows/pr-quality-gates.yml';
  const workflowPath = path.join(rootDir, workflowRel);
  if (fs.existsSync(workflowPath)) {
    const workflow = fs.readFileSync(workflowPath, 'utf8');
    const workspaceNames = collectWorkspacePackageNames(rootDir);
    const filterMatches = [...workflow.matchAll(/pnpm\s+--filter\s+([@a-zA-Z0-9_./-]+)/g)];
    for (const match of filterMatches) {
      const target = match[1];
      if (target.startsWith('./') || target.includes('*')) continue;
      if (!workspaceNames.has(target)) {
        violations.push(
          `[ci-filter] ${workflowRel} references unknown workspace package "${target}" (matches 0 packages silently)`,
        );
      }
    }
    if (!workflow.includes('@jiffoo/cloudflare-native-core-api test')) {
      violations.push(
        `[dual-backend-ci] ${workflowRel} must run @jiffoo/cloudflare-native-core-api tests alongside apps/api tests`,
      );
    }
    const apiShardRunner = 'scripts/run-core-api-ci-shard.mjs';
    const apiShardPath = path.join(rootDir, apiShardRunner);
    const hasApiShardRunner = workflow.includes(`node ${apiShardRunner} `) &&
      fs.existsSync(apiShardPath) &&
      /run\('pnpm',\s*\['--filter',\s*'api',\s*'exec',\s*'vitest',\s*'run',\s*'tests\/'/.test(fs.readFileSync(apiShardPath, 'utf8'));
    if (!workflow.includes('vitest run tests/') && !hasApiShardRunner) {
      violations.push(`[dual-backend-ci] ${workflowRel} must run apps/api test suite`);
    }
  } else {
    violations.push(`[ci-filter] Missing ${workflowRel}`);
  }

  // Guard 3: Cloudflare Native scheduled jobs must not regress to positional destructuring
  const cfIndexRel = 'apps/cloudflare-native-core-api/src/index.ts';
  const cfIndexPath = path.join(rootDir, cfIndexRel);
  if (fs.existsSync(cfIndexPath)) {
    const cfIndex = fs.readFileSync(cfIndexPath, 'utf8');
    if (!cfIndex.includes('runNamedScheduledJobs(')) {
      violations.push(
        `[named-cron] ${cfIndexRel} must execute scheduled jobs via runNamedScheduledJobs(...)`,
      );
    }
    if (/const\s*\[[^\]]+\]\s*=\s*await\s+Promise\.allSettled\(/.test(cfIndex)) {
      violations.push(
        `[named-cron] ${cfIndexRel} must not use positional tuple destructuring on Promise.allSettled()`,
      );
    }
  }

  // Guard 4: Runtime-neutral shared domain purity (Workers + Node + Browser)
  const domainDir = path.join(rootDir, 'packages/shared/src/domain');
  if (fs.existsSync(domainDir)) {
    const domainFiles = walkFiles(
      domainDir,
      (f) => /\.(ts|tsx|js|mjs)$/.test(f) && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'),
    );
    for (const file of domainFiles) {
      const source = fs.readFileSync(file, 'utf8');
      const rel = path.relative(rootDir, file);
      for (const spec of extractImportSpecifiers(source)) {
        if (FORBIDDEN_DOMAIN_IMPORT_PATTERNS.some((pattern) => pattern.test(spec))) {
          violations.push(
            `[pure-domain] ${rel} imports runtime-bound dependency "${spec}" (packages/shared/src/domain must stay runtime-neutral)`,
          );
        }
      }
    }
  }

  // Guard 5: Ratcheted line ceilings for tracked monolith hotspots
  for (const [rel, ceiling] of Object.entries(LINE_CEILINGS)) {
    const full = path.join(rootDir, rel);
    if (!fs.existsSync(full)) continue;
    const lineCount = fs.readFileSync(full, 'utf8').split(/\r?\n/).length;
    if (lineCount > ceiling) {
      violations.push(
        `[line-ceiling] ${rel} has ${lineCount} lines, exceeding ceiling of ${ceiling} lines; split new logic into domain modules`,
      );
    }
  }

  // Guard 6: Canonical shared domain modules must not be duplicated in apps or themes
  const canonicalDomainBasenames = new Set(['traffic-core.ts', 'traffic-default-rules.ts', 'qrcodegen.ts', 'native-rbac.ts']);
  for (const scanRoot of ['apps', 'packages']) {
    const files = walkFiles(path.join(rootDir, scanRoot), (f) => canonicalDomainBasenames.has(path.basename(f)));
    for (const file of files) {
      const rel = path.relative(rootDir, file).replace(/\\/g, '/');
      if (!rel.startsWith('packages/shared/src/domain/')) {
        violations.push(
          `[no-domain-duplicates] ${rel} duplicates a canonical shared domain module; import from packages/shared/src/domain instead`,
        );
      }
    }
  }

  // Guard 7: Admin RBAC role/permission tables must have a single source of truth
  for (const scanRoot of ['apps', 'packages']) {
    const files = walkFiles(
      path.join(rootDir, scanRoot),
      (f) => /\.(ts|tsx)$/.test(f) && !f.endsWith('.test.ts') && !f.endsWith('.d.ts'),
    );
    for (const file of files) {
      const rel = path.relative(rootDir, file).replace(/\\/g, '/');
      if (rel === 'packages/shared/src/domain/rbac/admin-rbac.ts') continue;
      const source = fs.readFileSync(file, 'utf8');
      if (/export\s+const\s+ADMIN_PERMISSIONS\s*=\s*\{/.test(source)) {
        violations.push(
          `[rbac-ssot] ${rel} redefines ADMIN_PERMISSIONS; import from packages/shared/src/domain/rbac instead`,
        );
      }
    }
  }

  // Guard 8: A native plugin module imports the framework by relative path. The repository compiles no module
  // in, so nothing else fails when one of those paths moves: only a deployment that lists modules does, which
  // is how v1.0.181 lost `native-rbac`, `traffic-core` and `traffic-default-rules`. Resolve each relative
  // import of a listed module's location the way a bundler does, and refuse the ones that land on nothing.
  const nativeModulesDir = path.join(rootDir, 'apps/cloudflare-native-core-api/src/native-modules');
  const resolveLikeBundler = (fromDir, spec) => {
    const base = path.resolve(fromDir, spec);
    return [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]
      .find((candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile());
  };
  if (fs.existsSync(nativeModulesDir)) {
    for (const file of walkFiles(nativeModulesDir, (f) => /\.(ts|tsx)$/.test(f) && !f.endsWith('.d.ts'))) {
      const rel = path.relative(rootDir, file).replace(/\\/g, '/');
      const source = fs.readFileSync(file, 'utf8');
      for (const spec of extractImportSpecifiers(source)) {
        if (!spec.startsWith('./') && !spec.startsWith('../')) continue;
        if (!resolveLikeBundler(path.dirname(file), spec)) {
          violations.push(
            `[native-module-contract] ${rel} imports "${spec}", which does not exist in the core app; a build that lists plugin modules cannot resolve it`,
          );
        }
      }
    }
  }
  // ...and the paths kept for those modules forward to the shared package and hold nothing of their own.
  const NATIVE_MODULE_FORWARDERS = Object.freeze({
    'apps/cloudflare-native-core-api/src/native-rbac': 'rbac',
    'apps/cloudflare-native-core-api/src/traffic-core': 'traffic',
    'apps/cloudflare-native-core-api/src/traffic-default-rules': 'traffic',
  });
  for (const [rel, domain] of Object.entries(NATIVE_MODULE_FORWARDERS)) {
    const dir = path.join(rootDir, rel);
    if (!fs.existsSync(dir)) continue;
    const files = walkFiles(dir, () => true).map((f) => path.relative(rootDir, f).replace(/\\/g, '/'));
    const forwarder = path.join(dir, 'index.ts');
    const body = fs.existsSync(forwarder)
      ? fs.readFileSync(forwarder, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      : '';
    const forwardsOnly = files.length === 1 && files[0] === `${rel}/index.ts`
      && /^\s*export \* from '\.\.\/\.\.\/\.\.\/\.\.\/packages\/shared\/src\/domain\/[a-z-]+';\s*$/.test(body)
      && body.includes(`/packages/shared/src/domain/${domain}'`);
    if (!forwardsOnly) {
      violations.push(
        `[native-module-contract] ${rel} is kept only as a forwarder to packages/shared/src/domain/${domain} for native plugin modules: it must hold index.ts alone, and that file nothing but the one export`,
      );
    }
  }

  return violations;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const violations = runArchitectureGuards(DEFAULT_ROOT);
  if (violations.length > 0) {
    console.error(`Architecture guards failed (${violations.length} violation${violations.length === 1 ? '' : 's'}):`);
    for (const v of violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }
  console.log('Architecture guards passed (0 violations).');
}
