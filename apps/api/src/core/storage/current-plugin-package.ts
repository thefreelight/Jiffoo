import { createHash } from 'node:crypto';
import { ApiError } from '@/utils/api-errors';
import { createReadStream, promises as fs } from 'node:fs';
import { pluginSigningError } from '@/core/extensions/shared/plugin-signing-policy';
import { prisma } from '@/config/database';
import { pluginPackageBlobStore } from './plugin-package-blob-store';
import { pluginPackageStore, type PluginPackage } from './plugin-package-store';
import { extractZipToTemp, cleanupTemp, readJsonFile, resolveExtractedPackageRoot, validatePluginManifest } from '@/core/extensions/shared/utils';
import type { PluginManifest } from '@/core/extensions/shared/types';
import { PLUGIN_MAX_ZIP_SIZE, readPluginZipEntries, buildPluginUiAssetIndex } from 'shared/plugin-signing';

type ResolutionCode = 'PLUGIN_PACKAGE_UNAVAILABLE' | 'PLUGIN_PACKAGE_CORRUPT' | 'PLUGIN_PACKAGE_MATERIALIZATION_TIMEOUT'
  | 'PLUGIN_REINSTALL_REQUIRED' | 'PLUGIN_TEST_SIGNING_DISABLED';

export class PluginPackageResolutionError extends ApiError {
  constructor(code: ResolutionCode, _statusCode: number, slug: string) {
    super(code);
    this.message = `Plugin package resolution failed for ${slug}: ${code}`;
  }
}

const pending = new Map<string, Promise<void>>();
const corrupt = new Set<string>();
let registryVersion: number | null = null;
export function setPluginPackageRegistryVersion(version: number): void {
  if (registryVersion === version) return;
  registryVersion = version;
  corrupt.clear();
}
const waiting: Array<() => void> = [];
let active = 0;
const BUDGET_MS = 10_000;

async function limited(task: () => Promise<void>): Promise<void> {
  if (active >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
  active++;
  try {
    await task();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

async function materialize(slug: string, zipHash: string): Promise<void> {
  const key = `${slug}:${zipHash}`;
  if (corrupt.has(key)) throw new PluginPackageResolutionError('PLUGIN_PACKAGE_CORRUPT', 500, slug);
  let flight = pending.get(key);
  if (!flight) {
    flight = limited(async () => {
      if (await pluginPackageStore.get(slug, zipHash)) return;
      if (process.env.NODE_ENV === 'test' && process.env.JIFFOO_TEST_PLUGIN_MATERIALIZE_OBSERVE === '1' && process.send) {
        process.send({ kind: 'plugin-materialize-read', slug, zipHash });
      }
      const blob = await pluginPackageBlobStore.get(slug, zipHash);
      if (!blob) throw new PluginPackageResolutionError('PLUGIN_PACKAGE_UNAVAILABLE', 503, slug);
      const bytes = Buffer.from(blob.bytes);
      if (blob.sizeBytes > PLUGIN_MAX_ZIP_SIZE || bytes.length > PLUGIN_MAX_ZIP_SIZE
        || blob.sizeBytes !== bytes.length || createHash('sha256').update(bytes).digest('hex') !== zipHash) {
        console.error('Corrupt plugin package blob', { slug, zipHash });
        corrupt.add(key);
        throw new PluginPackageResolutionError('PLUGIN_PACKAGE_CORRUPT', 500, slug);
      }
      let tempDir: string | null = null;
      let zipFile: { directory: string; filePath: string } | null = null;
      try {
        zipFile = await pluginPackageStore.createTemporaryFile('materialize', 'package.zip');
        await fs.writeFile(zipFile.filePath, bytes);
        tempDir = await extractZipToTemp(createReadStream(zipFile.filePath), 'plugin');
        const { rootDir, manifestPath } = await resolveExtractedPackageRoot(tempDir, 'plugin');
        const manifest = await readJsonFile<PluginManifest>(manifestPath);
        validatePluginManifest(manifest);
        const entries = readPluginZipEntries(bytes, true);
        const manifestEntry = entries.find(entry => entry.path === 'manifest.json')
          ?? entries.find(entry => /^[^/]+\/manifest\.json$/.test(entry.path));
        if (!manifestEntry) throw new PluginPackageResolutionError('PLUGIN_PACKAGE_CORRUPT', 500, slug);
        const root = manifestEntry.path.slice(0, -'manifest.json'.length);
        buildPluginUiAssetIndex(manifest, entries.filter(entry => !entry.path.endsWith('/')).map(entry => ({
          ...entry, path: root && entry.path.startsWith(root) ? entry.path.slice(root.length) : entry.path,
        })));
        if (manifest.slug !== slug) {
          console.error('Corrupt plugin package manifest', { slug, zipHash });
          corrupt.add(key);
          throw new PluginPackageResolutionError('PLUGIN_PACKAGE_CORRUPT', 500, slug);
        }
        if (process.env.NODE_ENV === 'test' && process.env.JIFFOO_TEST_PLUGIN_MATERIALIZE_BARRIER === '1' && process.send) {
          process.send({ kind: 'plugin-materialize-ready', slug, zipHash });
          await new Promise<void>((resolve) => {
            const release = (message: unknown) => {
              if ((message as { kind?: string })?.kind !== 'plugin-materialize-release') return;
              process.off('message', release);
              process.send?.({ kind: 'plugin-materialize-released', slug, zipHash });
              resolve();
            };
            process.on('message', release);
          });
        }
        if (process.env.NODE_ENV === 'test' && process.env.JIFFOO_TEST_PLUGIN_MATERIALIZE_OBSERVE === '1' && process.send) {
          process.send({ kind: 'plugin-materialize-publish', slug, zipHash });
        }
        await pluginPackageStore.put(slug, zipHash, rootDir);
      } finally {
        if (tempDir) await cleanupTemp(tempDir);
        if (zipFile) await fs.rm(zipFile.directory, { recursive: true, force: true });
      }
    });
    pending.set(key, flight);
    void flight.finally(() => pending.delete(key)).catch(() => undefined);
  }
  await flight;
}

export async function resolveCurrentPluginPackage(slug: string, expectedHash?: string, allowDeleted = false): Promise<PluginPackage> {
  const resolve = async () => {
    const readCurrent = async (hash?: string) => {
      const row = await prisma.pluginInstall.findUnique({
        where: { slug },
        select: { zipHash: true, deletedAt: true, trustLevel: true, signingRoot: true, signingRootFingerprint: true },
      });
      if (!row || (!allowDeleted && row.deletedAt) || !row.zipHash || (hash && row.zipHash !== hash))
        throw new PluginPackageResolutionError('PLUGIN_PACKAGE_UNAVAILABLE', 503, slug);
      const denied = pluginSigningError(row);
      if (denied) throw new PluginPackageResolutionError(denied.code, denied.statusCode, slug);
      return row.zipHash;
    };
    const zipHash = await readCurrent(expectedHash);
    let pkg = await pluginPackageStore.get(slug, zipHash);
    if (!pkg) {
      // The package store is a cache of the bytes the database holds, so a
      // process that finds no published copy rebuilds the package from the
      // database blob. A builtin package is no exception: the builtin sync and
      // the builtin installer both store its bytes, so a process with a cold or
      // private store resolves the builtin instead of failing.
      await materialize(slug, zipHash);
      pkg = await pluginPackageStore.get(slug, zipHash);
    }
    if (!pkg) throw new PluginPackageResolutionError('PLUGIN_PACKAGE_UNAVAILABLE', 503, slug);
    // Trust can change while the package is being materialized, even for the same ZIP.
    await readCurrent(zipHash);
    return pkg;
  };
  let handle: NodeJS.Timeout;
  const timer = new Promise<never>((_, reject) => {
    handle = setTimeout(() => reject(new PluginPackageResolutionError('PLUGIN_PACKAGE_MATERIALIZATION_TIMEOUT', 503, slug)), BUDGET_MS);
  });
  try {
    return await Promise.race([resolve(), timer]);
  } finally {
    clearTimeout(handle!);
  }
}
