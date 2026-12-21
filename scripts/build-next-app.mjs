import { spawnSync } from 'node:child_process';
import { copyFileSync, constants, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const edgeEntries = {
  admin: [
    'app/layout.tsx',
    'app/api/[[...path]]/route.ts',
    'app/health/route.ts',
    'app/[locale]/plugin-admin-ui/[slug]/[[...path]]/route.ts',
  ],
  shop: [
    'app/layout.tsx',
    'app/bff/[...path]/route.ts',
    'app/media/[...slug]/route.ts',
    'app/r/[slug]/[code]/route.ts',
    'app/releases/core/manifest.json/route.ts',
    'app/robots.ts',
    'app/sitemap.ts',
  ],
};

const [app, ...args] = process.argv.slice(2);
if (!Object.hasOwn(edgeEntries, app)) throw new Error('Choose admin or shop for the Next build.');
const appRoot = fileURLToPath(new URL(`../apps/${app}/`, import.meta.url));
const require = createRequire(join(appRoot, 'package.json'));
const next = require.resolve('next/dist/bin/next');
const branch = process.env.CF_PAGES_BRANCH;
const preview = process.env.CF_PAGES === '1' && Boolean(branch) && branch !== 'main';
const originals = new Map();
let stagedGlobal404;

try {
  if (preview) {
    if (app === 'shop') {
      const destination = join(appRoot, 'app/global-not-found.tsx');
      copyFileSync(join(appRoot, 'components/pages-preview-not-found.tsx'), destination, constants.COPYFILE_EXCL);
      stagedGlobal404 = destination;
    }
    for (const entry of edgeEntries[app]) {
      const file = join(appRoot, entry);
      const original = readFileSync(file);
      const source = original.toString('utf8');
      if (/^export const runtime\s*=\s*['"]edge['"]/m.test(source)) continue;
      const patched = /^export const runtime\s*=\s*['"]nodejs['"]/m.test(source)
        ? source.replace(/^export const runtime\s*=\s*['"]nodejs['"]/m, "export const runtime = 'edge'")
        : source + "\nexport const runtime = 'edge';\n";
      originals.set(file, original);
      writeFileSync(file, patched);
    }
  }

  const build = spawnSync(process.execPath, [next, 'build', ...(preview ? ['--webpack'] : []), ...args], {
    cwd: appRoot,
    env: preview ? { ...process.env, JIFFOO_PAGES_PREVIEW_BUILD: '1' } : process.env,
    stdio: 'inherit',
  });
  if (build.error) throw build.error;
  process.exitCode = build.status ?? 1;
} finally {
  for (const [file, original] of originals) writeFileSync(file, original);
  if (stagedGlobal404) unlinkSync(stagedGlobal404);
}
