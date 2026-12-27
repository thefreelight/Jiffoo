import { afterAll, describe, expect, it } from 'vitest';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prisma } from '@/config/database';
import { syncBuiltinPlugins } from '@/core/admin/extension-installer/builtin-sync';
import { packBuiltinPlugin } from '@/core/admin/extension-installer/builtin-package';
import { snapshotPluginRows, restoreBuiltinRows, assertPluginRowsUnchanged } from '../helpers/plugin-db-snapshot';

const builtinRoot = path.resolve('builtin-plugins');
const roots: string[] = [];

async function child(file: string, args: string[], extensionsRoot?: string): Promise<any> {
  const process = fork(path.resolve('tests/helpers', file), args, {
    execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...globalThis.process.env, NODE_ENV: 'test', ...(extensionsRoot ? { EXTENSIONS_PATH: extensionsRoot } : {}) },
  });
  let output = '';
  process.stdout?.on('data', (data) => { output += data.toString(); });
  process.stderr?.on('data', (data) => { output += data.toString(); });
  const exited = once(process, 'exit');
  const received = new Promise<any>((resolve, reject) => {
    process.on('message', (value: any) => {
      if (value?.kind === 'error') reject(new Error(value.message));
      else if (value?.kind === 'done' || value?.kind === 'packed') resolve(value);
    });
    process.once('error', reject);
    process.once('exit', (code) => reject(new Error(`Child exited ${code}: ${output}`)));
  });
  try {
    const result = await received;
    await exited;
    return result;
  } catch (error) {
    throw new Error(`${String(error)}\n${output}`);
  }
}

describe('builtin deterministic packing and local restore', () => {
  afterAll(async () => {
    await Promise.all(roots.map((root) => fs.rm(root, { recursive: true, force: true })));
  });

  it('A restores a builtin in an empty real-process root without DB, registry, or lifecycle changes', async () => {
    const slugs = (await fs.readdir(builtinRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    const original = await snapshotPluginRows(slugs);
    try {
    await syncBuiltinPlugins(builtinRoot);
    const before = await snapshotPluginRows(slugs);
    const beforeRows = await prisma.pluginInstall.findMany({ where: { source: 'builtin' }, orderBy: { slug: 'asc' } });
    const beforeRegistry = (await prisma.systemSettings.findUnique({ where: { id: 'system' } }))?.pluginRegistryVersion;
    const beforeAudit = await prisma.adminStaffAuditLog.count({ where: { action: 'BUILTIN_PLUGIN_INSTALLED' } });
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'builtin-restore-'));
    roots.push(root);
    expect(await fs.readdir(root)).toEqual([]);
    await child('builtin-cache-child.ts', [], root);
    const shipping = beforeRows.find((row) => row.slug === 'free-shipping');
    expect(shipping?.zipHash).toMatch(/^[a-f0-9]{64}$/);
    expect(await fs.readFile(path.join(root, 'plugins', 'free-shipping', shipping!.zipHash!, '.complete.json'), 'utf8'))
      .toBe(JSON.stringify({ slug: 'free-shipping', zipHash: shipping!.zipHash }));
    expect(await prisma.pluginInstall.findMany({ where: { source: 'builtin' }, orderBy: { slug: 'asc' } })).toEqual(beforeRows);
    expect((await prisma.systemSettings.findUnique({ where: { id: 'system' } }))?.pluginRegistryVersion).toBe(beforeRegistry);
    expect(await prisma.adminStaffAuditLog.count({ where: { action: 'BUILTIN_PLUGIN_INSTALLED' } })).toBe(beforeAudit);
    await fs.rm(root, { recursive: true, force: true });
    await assertPluginRowsUnchanged(before, slugs);
    } finally {
      await restoreBuiltinRows(original, slugs);
    }
  });

  it('B packs identical builtin bytes and hashes twice and in separate processes', async () => {
    const source = path.join(builtinRoot, 'manual-payment');
    const first = await packBuiltinPlugin(source);
    const second = await packBuiltinPlugin(source);
    expect(second.bytes).toEqual(first.bytes);
    const childA = await child('builtin-pack-child.ts', [source]);
    const childB = await child('builtin-pack-child.ts', [source]);
    expect([childA.hash, childB.hash]).toEqual([first.hash, first.hash]);
  });

  it.each(['lf', 'crlf'])('C upgrades an older %s builtin and restores its exact protected identity', async (checkout) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'builtin-version-'));
    roots.push(root);
    const source = path.join(root, 'free-shipping');
    await fs.cp(path.join(builtinRoot, 'free-shipping'), source, { recursive: true });
    const manifestPath = path.join(source, 'manifest.json');
    const scriptPath = path.join(source, 'index.js');
    const original = await fs.readFile(manifestPath, 'utf8');
    const script = (await fs.readFile(scriptPath, 'utf8')).replaceAll('\r\n', '\n');
    const legacyScript = checkout === 'crlf' ? script.replaceAll('\n', '\r\n') : script;
    const slugs = ['free-shipping'];
    const baseline = await snapshotPluginRows(slugs);
    try {
      await restoreBuiltinRows({ installs: [], blobs: [], installations: [] }, slugs);
      const manifest = JSON.parse(original);
      manifest.version = '0.0.1';
      await fs.writeFile(scriptPath, legacyScript);
      await fs.writeFile(manifestPath, JSON.stringify(manifest));
      await syncBuiltinPlugins(root);
      const old = await snapshotPluginRows(slugs);
      expect(old.installs[0].version).toBe('0.0.1');
      await fs.writeFile(scriptPath, legacyScript + '\n// Different content at the same version.\n');
      await expect(syncBuiltinPlugins(root)).rejects.toMatchObject({ code: 'PLUGIN_VERSION_CONTENT_CHANGED' });
      await assertPluginRowsUnchanged(old, slugs);
      await fs.writeFile(scriptPath, script);
      const before = (await prisma.systemSettings.findUniqueOrThrow({ where: { id: 'system' } })).pluginRegistryVersion;
      await fs.writeFile(manifestPath, original);
      await syncBuiltinPlugins(root);
      expect((await prisma.pluginInstall.findUniqueOrThrow({ where: { slug: 'free-shipping' } })).version)
        .toBe(JSON.parse(original).version);
      expect((await prisma.systemSettings.findUniqueOrThrow({ where: { id: 'system' } })).pluginRegistryVersion).toBeGreaterThan(before);
      const upgraded = await snapshotPluginRows(slugs);
      expect(upgraded.blobs).toHaveLength(2);
      expect(upgraded.blobs).toContainEqual(old.blobs[0]);
      expect(upgraded.installations[0]).toMatchObject({ enabled: old.installations[0].enabled, configJson: old.installations[0].configJson });
      await syncBuiltinPlugins(root);
      await assertPluginRowsUnchanged(upgraded, slugs);
      await fs.writeFile(manifestPath, JSON.stringify(manifest));
      await fs.writeFile(scriptPath, legacyScript);
      await expect(syncBuiltinPlugins(root)).rejects.toMatchObject({ code: 'PLUGIN_DOWNGRADE_NOT_SUPPORTED' });
      await assertPluginRowsUnchanged(upgraded, slugs);
      await restoreBuiltinRows(old, slugs);
      await syncBuiltinPlugins(root);
      await assertPluginRowsUnchanged(old, slugs);
    } finally {
      await restoreBuiltinRows(baseline, slugs);
    }
  });
});
