import { createHash } from 'crypto';
import { isDeepStrictEqual } from 'node:util';
import { promises as fs } from 'fs';
import path from 'path';
import { prisma } from '@/config/database';
import { themePackageStore } from '@/core/storage/plugin-package-store';
import { themePackageBlobStore } from '@/core/storage/theme-package-blob-store';
import { resolveThemePackage, ThemePackageResolutionError } from '@/core/storage/current-theme-package';
import { withThemeLeases, fenceThemeLeases, type ThemeLease } from '@/core/storage/theme-operation-lease';
import { packBuiltinPlugin } from './builtin-package';
import { ExtensionInstallerError } from '@/core/extensions/shared/errors';
import { validateThemeFiles, validateThemeZip, validateThemeManifest } from '@/core/storage/theme-validator';
import { audit, type ThemeTransaction } from './theme-runtime';
import { AuditService } from '@/core/audit/service';

type Transaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

function error(code: import('@/utils/api-errors').ErrorCode, message: string): never {
  throw new ExtensionInstallerError(message, { code });
}
function compareVersions(left: string, right: string): number {
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  for (let index = 0; index < 3; index++) if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  return 0;
}

/**
 * Install a theme package.
 *
 * The package store is written before the rows of the install, so the store
 * write never runs inside the transaction of the install. Without a
 * transaction of its own the install writes its rows in a short transaction of
 * its own. A caller that owns a transaction hands it over with its theme
 * operation leases, so the rows of the install join that transaction; the
 * store write then happens while the caller's transaction is open, because
 * the caller opened it before it called the install.
 */
export async function installTheme(archive: Buffer, options: { source: 'builtin' | 'uploaded'; confirmUnsigned?: boolean; actorUserId?: string }, transaction?: ThemeTransaction) {
  const { manifest, files } = validateThemeZip(archive);
  const packageHash = createHash('sha256').update(archive).digest('hex');
  const run = async (leases: ThemeLease[]) => {
    const actor = options.source === 'uploaded' && options.actorUserId
      ? await prisma.user.findUnique({ where: { id: options.actorUserId } }) : null;
    if (options.source === 'uploaded' && (!options.confirmUnsigned || !actor))
      error('UNSIGNED_CONFIRMATION_REQUIRED', 'Unsigned themes require explicit merchant confirmation');
    const existing = await prisma.theme.findUnique({ where: { slug: manifest.slug } });
    if (existing?.source === 'builtin' && options.source !== 'builtin') error('THEME_BUILTIN_CONFLICT', 'Builtin theme cannot be replaced');
    if (existing && existing.target !== manifest.target) error('THEME_TARGET_CONFLICT', 'Theme cannot change target');
    let repairBuiltin = false;
    if (existing?.source === 'builtin' && options.source === 'builtin') {
      try { validateThemeManifest(existing.manifestJson); }
      catch (cause) { if (!(cause instanceof ExtensionInstallerError)) throw cause; repairBuiltin = true; }
    }
    if (existing && !repairBuiltin) {
      const comparison = compareVersions(manifest.version, existing.version);
      if (options.source === 'builtin' && existing.source === 'builtin' && comparison < 0) return existing;
      if (comparison < 0 || comparison === 0 && (options.source !== 'builtin' || existing.packageHash !== packageHash))
        error('THEME_VERSION_CONFLICT', 'Theme changes require a higher version');
    }
    const directory = await themePackageStore.createTemporaryDirectory('theme-install');
    try {
      for (const [name, data] of files) {
        const destination = path.join(directory, name);
        await fs.mkdir(path.dirname(destination), { recursive: true }); await fs.writeFile(destination, data);
      }
      await themePackageStore.put(manifest.slug, packageHash, directory);
      const write = async (tx: Transaction) => {
        await fenceThemeLeases(tx, leases);
        const saved = await tx.theme.upsert({
          where: { slug: manifest.slug },
          create: { slug: manifest.slug, version: manifest.version, target: manifest.target, name: manifest.name,
            manifestJson: manifest as never, packageHash, source: options.source, trustLevel: options.source === 'builtin' ? 'builtin' : 'unsigned' },
          update: existing?.packageHash === packageHash && isDeepStrictEqual(existing.manifestJson, manifest) ? {} : { version: manifest.version, name: manifest.name,
            manifestJson: manifest as never, packageHash, source: options.source, trustLevel: options.source === 'builtin' ? 'builtin' : 'unsigned' },
        });
        await themePackageBlobStore.put(tx, manifest.slug, packageHash, archive);
        if (existing?.source === 'builtin' && options.source === 'builtin' && !repairBuiltin
            && compareVersions(manifest.version, existing.version) > 0)
          await themePackageBlobStore.retainBuiltinUpgrade(tx, manifest.slug, existing.packageHash, packageHash);
        if (existing?.packageHash === packageHash) return saved;
        if (actor) await AuditService.writeStaffAudit(tx, {
          staffUserId: actor.id, staffEmail: actor.email, staffUsername: actor.username,
          actorUserId: actor.id, actorEmail: actor.email, actorUsername: actor.username,
          action: 'THEME_UNSIGNED_INSTALL_CONFIRMED', metadata: { slug: manifest.slug, version: manifest.version, packageHash },
        });
        if ((await tx.themeActive.updateMany({ where: { slug: manifest.slug }, data: { packageHash } })).count) {
          await tx.themeActivation.create({ data: { target: manifest.target, slug: manifest.slug, packageHash, actorId: options.actorUserId ?? 'system' } });
        }
        await audit(tx, options.actorUserId ?? 'system', 'theme.install', manifest.slug, { version: manifest.version, source: options.source, packageHash });
        return saved;
      };
      if (transaction) return await write(transaction.tx);
      return await prisma.$transaction(write);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
  };
  if (transaction) return run(transaction.leases);
  return withThemeLeases(manifest.target, manifest.slug, 'install', run);
}

export async function installBuiltinTheme(directory: string, transaction?: ThemeTransaction) {
  await validateBuiltinTheme(directory);
  return installTheme((await packBuiltinPlugin(directory)).bytes, { source: 'builtin' }, transaction);
}
export async function validateBuiltinTheme(directory: string) {
  const files = new Map<string, Buffer>();
  const visit = async (relative = ''): Promise<void> => {
    for (const entry of await fs.readdir(path.join(directory, relative), { withFileTypes: true })) {
      const name = path.posix.join(relative.replaceAll('\\', '/'), entry.name);
      if (entry.isDirectory()) await visit(name);
      else if (entry.isFile()) files.set(name, await fs.readFile(path.join(directory, name)));
      else error('THEME_SYMLINK', name);
    }
  };
  await visit(); return validateThemeFiles(files);
}

export async function uninstallTheme(slug: string, actorId = 'system') {
  const initial = await prisma.theme.findUnique({ where: { slug } });
  if (!initial) error('THEME_NOT_FOUND', 'Theme not found');
  return withThemeLeases(initial.target, slug, 'uninstall', leases => prisma.$transaction(async tx => {
    await fenceThemeLeases(tx, leases);
    const theme = await tx.theme.findUnique({ where: { slug } });
    if (!theme) error('THEME_NOT_FOUND', 'Theme not found');
    if (theme.source === 'builtin') error('THEME_BUILTIN_CONFLICT', 'Builtin themes cannot be uninstalled');
    if (await tx.themeActive.findFirst({ where: { slug } })) error('THEME_ACTIVE', 'Active themes cannot be uninstalled');
    await tx.theme.delete({ where: { slug } });
    await audit(tx, actorId, 'theme.uninstall', slug);
    return { slug, deleted: true };
  }));
}

export async function readThemeAsset(slug: string, packageHash: string, relative: string) {
  if (!/^[a-f0-9]{64}$/.test(packageHash) || !/^(?:assets\/[a-zA-Z0-9_/-]+\.(?:png|jpe?g|webp)|fonts\/[a-zA-Z0-9_/-]+\.woff2)$/.test(relative)
    || relative.split('/').some(part => part === '..' || part === '.')) return null;
  const theme = await prisma.theme.findUnique({ where: { slug } });
  if (!theme) return null;
  if (!await prisma.themePackageBlob.count({ where: { themeSlug: slug, packageHash } })) {
    if (theme.packageHash === packageHash) throw new ThemePackageResolutionError('THEME_PACKAGE_UNAVAILABLE');
    return null;
  }
  const pkg = await resolveThemePackage(slug, packageHash);
  if (!await pkg.exists(relative)) return null;
  const content = await fs.readFile(pkg.getEntryPath(relative));
  const type = relative.endsWith('.woff2') ? 'font/woff2' : relative.endsWith('.png') ? 'image/png' : relative.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
  return { content, type, etag: `"${createHash('sha256').update(content).digest('hex')}"` };
}
