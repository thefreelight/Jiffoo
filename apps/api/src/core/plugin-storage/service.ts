import { createHash, randomUUID } from 'node:crypto';
import type { PluginFile } from '@prisma/client';
import type { PluginFileReference, PluginStorage, PluginStorageOptions, TaskPrincipal } from '@jiffoo/shared';
import { prisma } from '@/config/database';
import { env } from '@/config/env';
import { ApiError } from '@/utils/api-errors';
import { AdminAuditService } from '@/core/admin/audit-events/service';
import { PluginStorageAdmissionService } from '@/core/extensions/runtime/storage-admission-service';
import { assertTaskOperation, lockTaskScheduler, validateTaskPrincipal, taskDatabaseTime, type TaskTransaction } from '@/core/plugins/tasks';
import { uploadedObjectStore, type UploadedObjectStore } from '@/core/storage/uploaded-object-store';
import { sharedProtection } from '@/infra/shared-protection';
import { collectFile, fileTypes, untilAbort, validateFileContent, type FileType } from './content';
import { createHandoffs } from './handoffs';
import { signFileGrant, verifyFileGrant } from './grants';
import { signPublicFileGrant, verifyPublicFileGrant } from './grants';
import { hostCapabilityAdapters } from '@/core/extensions/host-capabilities/service';

type Authority = { installationId: string; principal: TaskPrincipal; generation: bigint; signal?: AbortSignal };
/**
 * The attempt budget of one cleanup row.
 *
 * A row that keeps failing becomes a dead letter after this many attempts:
 * it is never claimed again, so a remote object that can never be deleted
 * stops consuming the sweep and becomes visible to an operator through the
 * plugin recovery listing instead of being retried for years.
 */
export const PLUGIN_FILE_CLEANUP_MAX_ATTEMPTS = 12;
export type StorageAuthorization = (tx: TaskTransaction) => Promise<Authority>;
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const owner = (authority: Authority) => ({ ownerType: authority.principal.type.toUpperCase(), ownerId: authority.principal.id });

async function admit(tx: TaskTransaction, authorize: StorageAuthorization) {
  await lockTaskScheduler(tx);
  const authority = await authorize(tx);
  const live = await PluginStorageAdmissionService.current(tx, authority.installationId);
  if (live.generation !== authority.generation) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
  await tx.$queryRaw`SELECT id FROM public.users WHERE id = ${authority.principal.id} FOR SHARE`;
  await validateTaskPrincipal(tx, authority.installationId, authority.principal);
  authority.signal?.throwIfAborted();
  return authority;
}

/**
 * The cheap part of the admission, re-checked inside the reservation.
 *
 * The admission runs in its own transaction, so the installation may have
 * been disabled and the principal revoked before the reservation takes the
 * quota locks. The generation and the principal are checked again under the
 * same transaction as the reservation, so a revoked authority never reserves
 * quota and never reserves a file row. The order of the checks is the order
 * of the admission: the installation first, the principal second.
 */
async function revalidateAuthority(tx: TaskTransaction, authority: Authority) {
  const live = await PluginStorageAdmissionService.current(tx, authority.installationId);
  if (live.generation !== authority.generation) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
  await tx.$queryRaw`SELECT id FROM public.users WHERE id = ${authority.principal.id} FOR SHARE`;
  await validateTaskPrincipal(tx, authority.installationId, authority.principal);
}

async function lockQuotas(tx: TaskTransaction, installationId: string, ownerType: string, ownerId: string, create: boolean) {
  for (const key of [{ installationId, ownerType: 'INSTALLATION', ownerId: '' }, { installationId, ownerType, ownerId }]) {
    if (create) await tx.pluginStorageQuota.upsert({ where: { installationId_ownerType_ownerId: key }, create: key, update: {} });
    await tx.$queryRaw`SELECT "installationId" FROM public.plugin_storage_quotas WHERE "installationId" = ${installationId} AND "ownerType" = ${key.ownerType} AND "ownerId" = ${key.ownerId} FOR UPDATE`;
  }
}

async function ownedFile(tx: TaskTransaction, authority: Authority, reference: string) {
  if (typeof reference !== 'string' || !uuid.test(reference)) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
  const file = await tx.pluginFile.findFirst({ where: { id: reference, installationId: authority.installationId, ...owner(authority), state: 'READY', deletedAt: null } });
  if (!file?.sha256) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
  return file;
}

async function queueCleanup(tx: TaskTransaction, file: PluginFile) {
  await tx.pluginFileCleanup.upsert({ where: { objectKey: file.objectKey }, create: { fileId: file.id, installationId: file.installationId, objectKey: file.objectKey }, update: {} });
  await tx.pluginFile.updateMany({ where: { id: file.id }, data: { state: 'DELETING', deletedAt: new Date() } });
}

/** Owns private metadata, quotas and durable cleanup. No public object paths escape. */
export class PluginStorageService {
  constructor(private readonly store: UploadedObjectStore = uploadedObjectStore) {}

  private async action(tx: TaskTransaction, authority: Authority, action: string) {
    await hostCapabilityAdapters().requirePluginAction(tx, authority.installationId, authority.principal, action);
  }

  private async lockedFile(tx: TaskTransaction, authority: Authority, reference: string) {
    if (typeof reference !== 'string' || !uuid.test(reference)) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
    await tx.$queryRaw`SELECT id FROM public.plugin_files WHERE id = ${reference} FOR UPDATE`;
    return ownedFile(tx, authority, reference);
  }

  async publish(authorize: StorageAuthorization, reference: string) {
    return prisma.$transaction(async tx => {
      const authority = await admit(tx, authorize);
      await this.action(tx, authority, 'storage.publish');
      const file = await this.lockedFile(tx, authority, reference);
      if (!file.contentType.startsWith('image/')) throw new ApiError('FORBIDDEN_FILE_TYPE');
      const existing = await tx.pluginFilePublication.findFirst({ where: { installationId: authority.installationId, fileId: file.id, status: 'PUBLISHED' } });
      if (existing) return { publicationId: existing.id };
      const revision = file.publicationRevision + 1n;
      await tx.pluginFile.update({ where: { id: file.id }, data: { publicationRevision: revision } });
      const publication = await tx.pluginFilePublication.create({ data: { installationId: authority.installationId, fileId: file.id,
        revision, publishedBy: authority.principal.id } });
      await AdminAuditService.record(tx, { actorId: authority.principal.id, action: 'PLUGIN_FILE_PUBLISHED', targetType: 'plugin-file', targetId: file.id, summary: { publicationId: publication.id } });
      return { publicationId: publication.id };
    });
  }

  async unpublish(authorize: StorageAuthorization, reference: string) {
    return prisma.$transaction(async tx => {
      const authority = await admit(tx, authorize);
      await this.action(tx, authority, 'storage.publish');
      if (typeof reference !== 'string' || !uuid.test(reference)) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      await tx.$queryRaw`SELECT id FROM public.plugin_files WHERE id = ${reference} FOR UPDATE`;
      const file = await tx.pluginFile.findFirst({ where: { id: reference, installationId: authority.installationId, ownerType: 'ADMIN', state: 'READY', deletedAt: null } });
      if (!file) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      const result = await tx.pluginFilePublication.updateMany({ where: { installationId: authority.installationId, fileId: file.id, status: 'PUBLISHED' },
        data: { status: 'REVOKED', revokedAt: await taskDatabaseTime(tx) } });
      if (result.count) {
        await tx.pluginFile.update({ where: { id: file.id }, data: { publicationRevision: { increment: 1 } } });
        await AdminAuditService.record(tx, { actorId: authority.principal.id, action: 'PLUGIN_FILE_UNPUBLISHED', targetType: 'plugin-file', targetId: file.id, summary: {} });
      }
      return { revoked: true as const };
    });
  }

  async publicUrl(installationId: string, publicationId: string) {
    return prisma.$transaction(async tx => {
      await assertTaskOperation(tx, installationId);
      const publication = await tx.pluginFilePublication.findFirst({ where: { id: publicationId, installationId, status: 'PUBLISHED' } });
      if (!publication) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      const installation = await PluginStorageAdmissionService.current(tx, installationId);
      const file = await tx.pluginFile.findFirst({ where: { id: publication.fileId, installationId, state: 'READY', deletedAt: null, publicationRevision: publication.revision } });
      if (!file?.sha256) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      const grant = signPublicFileGrant({ publicationId, fileId: file.id, installationId, revision: publication.revision.toString(), generation: installation.generation.toString(), sha256: file.sha256 }, await taskDatabaseTime(tx));
      return { url: `/api/v1/plugin-public-files/${publicationId}?token=${encodeURIComponent(grant.token)}`, expiresAt: grant.expiresAt };
    });
  }

  async readPublicGrant(publicationId: string, token: string) {
    const claims = verifyPublicFileGrant(token);
    if (claims.publicationId !== publicationId) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
    const check = () => prisma.$transaction(async tx => {
      const now = await taskDatabaseTime(tx);
      if (claims.exp * 1000 <= now.getTime()) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      const installation = await PluginStorageAdmissionService.current(tx, claims.installationId);
      if (installation.generation.toString() !== claims.generation) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      const publication = await tx.pluginFilePublication.findFirst({ where: { id: publicationId, installationId: claims.installationId, fileId: claims.fileId, revision: BigInt(claims.revision), status: 'PUBLISHED' } });
      if (!publication) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      const file = await tx.pluginFile.findFirst({ where: { id: claims.fileId, installationId: claims.installationId, state: 'READY', deletedAt: null, publicationRevision: publication.revision, sha256: claims.sha256 } });
      if (!file || !file.contentType.startsWith('image/')) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      return file;
    });
    const file = await check();
    const signal = AbortSignal.timeout(15_000);
    const content = await untilAbort(this.store.read(file.objectKey, Number(file.sizeBytes), signal), signal);
    if (!content || content.length !== Number(file.sizeBytes) || digest(content) !== claims.sha256) throw new ApiError('UPLOAD_STORAGE_CORRUPT');
    await check();
    return { content, contentType: file.contentType as FileType };
  }

  async reference(authorize: StorageAuthorization, reference: string, key: string, retain: boolean) {
    if (typeof key !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(key)) throw new ApiError('VALIDATION_ERROR');
    return prisma.$transaction(async tx => {
      const authority = await admit(tx, authorize);
      if (typeof reference !== 'string' || !uuid.test(reference)) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      await tx.$queryRaw`SELECT id FROM public.plugin_files WHERE id = ${reference} FOR UPDATE`;
      const file = await tx.pluginFile.findFirst({ where: { id: reference, installationId: authority.installationId, state: 'READY', deletedAt: null } });
      if (!file) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      if (file.ownerType !== owner(authority).ownerType || file.ownerId !== authority.principal.id) await this.action(tx, authority, 'storage.delete');
      const identity = { installationId: authority.installationId, fileId: file.id, key };
      if (retain) await tx.pluginFileReference.upsert({ where: { installationId_fileId_key: identity },
        create: identity, update: { status: 'ACTIVE', releasedAt: null } });
      else await tx.pluginFileReference.updateMany({ where: { ...identity, status: 'ACTIVE' }, data: { status: 'RELEASED', releasedAt: await taskDatabaseTime(tx) } });
      return { retained: retain };
    });
  }

  async deleteFile(authorize: StorageAuthorization, reference: string, idempotencyKey: string) {
    if (typeof reference !== 'string' || !uuid.test(reference)) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
    if (typeof idempotencyKey !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(idempotencyKey)) throw new ApiError('VALIDATION_ERROR');
    return prisma.$transaction(async tx => {
      const authority = await admit(tx, authorize);
      await this.action(tx, authority, 'storage.delete');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`plugin-file-delete:${authority.installationId}:${idempotencyKey}`}, 0))`;
      await tx.$queryRaw`SELECT id FROM public.plugin_files WHERE id = ${reference} FOR UPDATE`;
      const inputHash = digest(Buffer.from(JSON.stringify({ reference, principal: authority.principal })));
      const identity = { installationId: authority.installationId, idempotencyKey };
      const existing = await tx.pluginFileOperation.findUnique({ where: { installationId_idempotencyKey: identity } });
      if (existing) {
        if (existing.inputHash !== inputHash) throw new ApiError('PLUGIN_FILE_IDEMPOTENCY_CONFLICT');
        return { operationId: existing.id, status: existing.status };
      }
      const file = await tx.pluginFile.findFirst({ where: { id: reference, installationId: authority.installationId, state: 'READY', deletedAt: null } });
      if (!file) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      if (await tx.pluginFileReference.count({ where: { installationId: authority.installationId, fileId: file.id, status: 'ACTIVE' } })) throw new ApiError('PLUGIN_FILE_REFERENCED');
      const operation = await tx.pluginFileOperation.create({ data: { ...identity, inputHash, kind: 'DELETE', fileId: file.id } });
      await tx.pluginFilePublication.updateMany({ where: { installationId: authority.installationId, fileId: file.id, status: 'PUBLISHED' }, data: { status: 'REVOKED', revokedAt: await taskDatabaseTime(tx) } });
      await queueCleanup(tx, file);
      await tx.pluginFileCleanup.update({ where: { objectKey: file.objectKey }, data: { operationId: operation.id, nextAttemptAt: await taskDatabaseTime(tx) } });
      await AdminAuditService.record(tx, { actorId: authority.principal.id, action: 'PLUGIN_FILE_DELETION_REQUESTED', targetType: 'plugin-file', targetId: file.id, summary: { operationId: operation.id } });
      return { operationId: operation.id, status: operation.status };
    });
  }

  async deletion(authorize: StorageAuthorization, operationId: string) {
    return prisma.$transaction(async tx => {
      const authority = await admit(tx, authorize);
      await this.action(tx, authority, 'storage.delete');
      const operation = await tx.pluginFileOperation.findFirst({ where: { id: operationId, installationId: authority.installationId, kind: 'DELETE' } });
      if (!operation) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      return { operationId: operation.id, status: operation.status, lastError: operation.lastError,
        completedAt: operation.completedAt?.toISOString() ?? null, erasureScope: 'active-object' as const };
    });
  }

  async put(authorize: StorageAuthorization, content: Uint8Array | AsyncIterable<Uint8Array>, contentType: FileType,
    onReady?: (tx: TaskTransaction, file: PluginFileReference) => Promise<void>): Promise<PluginFileReference> {
    if (!Object.hasOwn(fileTypes, contentType)) throw new ApiError('FORBIDDEN_FILE_TYPE');
    // The authority is admitted in its own short transaction. The rate
    // limiting below then runs without an open database transaction, so a
    // slow Redis call never holds the installation or owner quota locks.
    // The order of the checks stays the same: the admission decides the
    // plugin and the principal first, the rate limits come next and the
    // quota reservation last.
    const authority = await prisma.$transaction(async tx => admit(tx, authorize));
    const installationPermit = await sharedProtection.rate(`jiffoo:private-upload:${authority.installationId}`, 60_000, 100);
    if (!installationPermit.allowed) throw new ApiError('RATE_LIMITED');
    const permit = await sharedProtection.rate(`jiffoo:private-upload:${authority.installationId}:${authority.principal.type}:${authority.principal.id}`, 60_000, 20);
    if (!permit.allowed) throw new ApiError('RATE_LIMITED');
    const reservation = await prisma.$transaction(async tx => {
      // The authority is re-checked here, before the quota locks are taken:
      // the installation may have been disabled and the principal revoked
      // between the admission above and this reservation.
      await revalidateAuthority(tx, authority);
      const identity = owner(authority), reserve = BigInt(env.PLUGIN_UPLOAD_MAX_BYTES);
      await lockQuotas(tx, authority.installationId, identity.ownerType, identity.ownerId, true);
      for (const [type, id, cap] of [['INSTALLATION', '', 1073741824n], [identity.ownerType, identity.ownerId, 104857600n]] as const) {
        const key = { installationId: authority.installationId, ownerType: type, ownerId: id };
        const quota = await tx.pluginStorageQuota.findUniqueOrThrow({ where: { installationId_ownerType_ownerId: key } });
        if (quota.usedBytes + quota.reservedBytes + reserve > cap) throw new ApiError('PLUGIN_STORAGE_QUOTA_EXCEEDED');
        await tx.pluginStorageQuota.update({ where: { installationId_ownerType_ownerId: key }, data: { reservedBytes: { increment: reserve } } });
      }
      const now = await taskDatabaseTime(tx);
      const file = await tx.pluginFile.create({ data: { installationId: authority.installationId, ...identity,
        objectKey: `private/${authority.installationId}/${identity.ownerType}/${createHash('sha256').update(identity.ownerId).digest('hex')}/${randomUUID()}`,
        contentType, reservedBytes: reserve, reservationExpiresAt: new Date(now.getTime() + 120_000) } });
      return { authority, file };
    });
    const signal = AbortSignal.any([AbortSignal.timeout(60_000), ...(reservation.authority.signal ? [reservation.authority.signal] : [])]);
    try {
      const bytes = await collectFile(content, env.PLUGIN_UPLOAD_MAX_BYTES, signal);
      await untilAbort(validateFileContent(bytes, contentType), signal);
      await untilAbort(this.store.put(reservation.file.objectKey, bytes, contentType, signal), signal);
      const metadata = await untilAbort(this.store.head(reservation.file.objectKey, signal), signal);
      if (metadata?.size !== bytes.length) throw new ApiError('UPLOAD_STORAGE_CORRUPT');
      const stored = await untilAbort(this.store.read(reservation.file.objectKey, bytes.length, signal), signal);
      const sha256 = digest(bytes);
      const result = { reference: reservation.file.id, contentType, size: bytes.length, sha256 };
      if (!stored || digest(stored) !== sha256) throw new ApiError('UPLOAD_STORAGE_CORRUPT');
      await prisma.$transaction(async tx => {
        const authority = await admit(tx, authorize);
        if (authority.installationId !== reservation.authority.installationId || authority.generation !== reservation.authority.generation
          || authority.principal.id !== reservation.authority.principal.id || authority.principal.type !== reservation.authority.principal.type) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
        const identity = owner(authority);
        await lockQuotas(tx, authority.installationId, identity.ownerType, identity.ownerId, false);
        const now = await taskDatabaseTime(tx);
        const updated = await tx.pluginFile.updateMany({ where: { id: reservation.file.id, state: 'RESERVED', reservationExpiresAt: { gt: now } }, data: { state: 'READY', sha256, sizeBytes: bytes.length, reservedBytes: 0 } });
        if (!updated.count) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
        for (const key of [{ installationId: authority.installationId, ownerType: 'INSTALLATION', ownerId: '' }, { installationId: authority.installationId, ...identity }]) {
          await tx.pluginStorageQuota.update({ where: { installationId_ownerType_ownerId: key }, data: { reservedBytes: { decrement: reservation.file.reservedBytes }, usedBytes: { increment: bytes.length } } });
        }
        // Publish the copy receipt and its charged, readable file atomically.
        await onReady?.(tx, result);
        signal.throwIfAborted();
      });
      return result;
    } catch (error) {
      // Reservation expiry also recovers a crash before this compensation commits.
      await prisma.$transaction(async tx => {
        // Wait out any uncertain commit before deciding whether the reservation
        // still needs cleanup. A committed receipt must keep its READY file.
        await tx.$queryRaw`SELECT id FROM public.plugin_files WHERE id = ${reservation.file.id} FOR UPDATE`;
        const file = await tx.pluginFile.findFirst({ where: { id: reservation.file.id, state: 'RESERVED' } });
        if (file) await queueCleanup(tx, file);
      });
      throw error;
    }
  }

  async get(authorize: StorageAuthorization, reference: string) {
    const { file, authority } = await prisma.$transaction(async tx => { const authority = await admit(tx, authorize); return { authority, file: await ownedFile(tx, authority, reference) }; });
    const signal = AbortSignal.any([AbortSignal.timeout(15_000), ...(authority.signal ? [authority.signal] : [])]);
    const bytes = await untilAbort(this.store.read(file.objectKey, Number(file.sizeBytes), signal), signal);
    if (!bytes || bytes.length !== Number(file.sizeBytes) || digest(bytes) !== file.sha256) throw new ApiError('UPLOAD_STORAGE_CORRUPT');
    await prisma.$transaction(async tx => { await ownedFile(tx, await admit(tx, authorize), reference); });
    signal.throwIfAborted();
    return bytes;
  }

  async readUrl(authorize: StorageAuthorization, reference: string, attachment = false) {
    return prisma.$transaction(async tx => {
      const authority = await admit(tx, authorize), file = await ownedFile(tx, authority, reference);
      const disposition = attachment || !file.contentType.startsWith('image/') ? 'attachment' : 'inline';
      const grant = signFileGrant({ fileId: file.id, installationId: file.installationId, ownerType: file.ownerType as 'CUSTOMER' | 'ADMIN', ownerId: file.ownerId,
        sha256: file.sha256!, generation: authority.generation.toString(), disposition }, await taskDatabaseTime(tx));
      return { url: `/api/v1/plugin-files/${file.id}?token=${encodeURIComponent(grant.token)}`, expiresAt: grant.expiresAt };
    });
  }

  async readGrant(reference: string, token: string) {
    const claims = verifyFileGrant(token);
    if (claims.fileId !== reference) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
    const authorize: StorageAuthorization = async tx => {
      if (claims.exp * 1000 <= (await taskDatabaseTime(tx)).getTime()) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      const authority = { installationId: claims.installationId, generation: BigInt(claims.generation), principal: { type: claims.ownerType === 'ADMIN' ? 'admin' as const : 'customer' as const, id: claims.ownerId } };
      const file = await ownedFile(tx, authority, reference);
      if (file.sha256 !== claims.sha256 || !file.contentType.startsWith('image/') && claims.disposition !== 'attachment') throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      return authority;
    };
    const content = await this.get(authorize, reference);
    const file = await prisma.$transaction(async tx => ownedFile(tx, await admit(tx, authorize), reference));
    return { content, contentType: file.contentType as FileType, disposition: claims.disposition };
  }

  static async purgeInstallation(tx: TaskTransaction, installationId: string, actorId: string) {
    await lockTaskScheduler(tx);
    if (await tx.pluginFileReference.count({ where: { installationId, status: 'ACTIVE' } })) throw new ApiError('PLUGIN_FILE_REFERENCED');
    await tx.pluginFilePublication.updateMany({ where: { installationId, status: 'PUBLISHED' }, data: { status: 'REVOKED', revokedAt: await taskDatabaseTime(tx) } });
    const files = await tx.pluginFile.findMany({ where: { installationId } });
    for (const file of files) await queueCleanup(tx, file);
    await AdminAuditService.record(tx, { actorId, action: 'PLUGIN_FILES_PURGED', targetType: 'plugin', targetId: installationId, summary: { files: files.length } });
  }

  async cleanup(isStopping: () => boolean = () => false) {
    // The reservation sweep queues at most twenty-five expired reservations,
    // two writes each. The timeout is sized for that work, so a slow database
    // rolls the sweep back instead of holding it open; the next sweep picks
    // the reservations up again. The remote object store delete stays outside
    // the transaction, and the quota accounting stays under the quota row lock
    // in the completion transaction below.
    await prisma.$transaction(async tx => {
      await lockTaskScheduler(tx);
      const now = await taskDatabaseTime(tx);
      const expired = await tx.pluginFile.findMany({ where: { state: 'RESERVED', reservationExpiresAt: { lte: now } }, orderBy: { reservationExpiresAt: 'asc' }, take: 25 });
      for (const file of expired) await queueCleanup(tx, file);
    }, { maxWait: 10_000, timeout: 30_000 });
    for (let count = 0; count < 25 && !isStopping(); count++) {
      const claim = await prisma.$transaction(async tx => {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM public.plugin_file_cleanup WHERE status = 'PENDING' AND "nextAttemptAt" <= clock_timestamp() AND ("leaseUntil" IS NULL OR "leaseUntil" <= clock_timestamp()) ORDER BY "nextAttemptAt", id FOR UPDATE SKIP LOCKED LIMIT 1`;
        if (!rows.length) return null;
        const now = await taskDatabaseTime(tx);
        return tx.pluginFileCleanup.update({ where: { id: rows[0].id }, data: { claimToken: randomUUID(), leaseUntil: new Date(now.getTime() + 30_000) } });
      });
      if (!claim) break;
      let failure: string | null = null;
      try {
        const signal = AbortSignal.timeout(15_000);
        await untilAbort(this.store.delete(claim.objectKey, signal), signal);
        if (await untilAbort(this.store.head(claim.objectKey, signal), signal)) throw new ApiError('UPLOAD_STORAGE_CORRUPT');
      } catch (error) { failure = error instanceof ApiError ? error.code : 'UPLOAD_STORAGE_UNAVAILABLE'; }
      await prisma.$transaction(async tx => {
        await lockTaskScheduler(tx);
        await tx.$queryRaw`SELECT id FROM public.plugin_file_cleanup WHERE id = ${claim.id} FOR UPDATE`;
        const now = await taskDatabaseTime(tx);
        const live = await tx.pluginFileCleanup.findFirst({ where: { id: claim.id, claimToken: claim.claimToken, leaseUntil: { gt: now } } });
        if (!live) return;
        if (!failure && live.fileId) {
          const file = await tx.pluginFile.findUnique({ where: { id: live.fileId } });
          if (file) {
            await lockQuotas(tx, file.installationId, file.ownerType, file.ownerId, false);
            for (const key of [{ installationId: file.installationId, ownerType: 'INSTALLATION', ownerId: '' }, { installationId: file.installationId, ownerType: file.ownerType, ownerId: file.ownerId }]) {
              await tx.pluginStorageQuota.updateMany({ where: key, data: { reservedBytes: { decrement: file.reservedBytes }, usedBytes: { decrement: file.sizeBytes } } });
            }
            await tx.pluginFile.delete({ where: { id: file.id } });
          }
        }
        // Keep an immutable-key tombstone: cancellation cannot prevent a late remote PUT.
        // A row whose delete never succeeds becomes a dead letter when it exhausts
        // the attempt budget: it is never claimed again and the operator sees it
        // in the plugin recovery listing.
        const attempts = live.attempts + 1;
        const dead = failure !== null && attempts >= PLUGIN_FILE_CLEANUP_MAX_ATTEMPTS;
        if (live.operationId) await tx.pluginFileOperation.updateMany({ where: { id: live.operationId, status: { not: 'DELETED' } },
          data: { status: !failure ? 'DELETED' : dead ? 'FAILED' : 'PENDING', lastError: failure,
            completedAt: !failure ? now : null, result: !failure ? { erasureScope: 'active-object' } : undefined } });
        await tx.pluginFileCleanup.updateMany({ where: { id: claim.id, claimToken: claim.claimToken, leaseUntil: { gt: now } }, data: {
          fileId: failure ? live.fileId : null, claimToken: null, leaseUntil: null, lastError: failure,
          attempts, status: dead ? 'DEAD' : 'PENDING',
          nextAttemptAt: new Date(now.getTime() + (failure ? Math.min(3_600_000, 1000 * 2 ** Math.min(live.attempts, 12)) : 86_400_000)),
        } });
      });
    }
  }

  /**
   * Resets a dead cleanup row so the existing sweep tries the remote delete
   * again. Only a DEAD row can be retried: a live row is already owned by the
   * sweep, and a missing row is indistinguishable from a non-dead one.
   */
  async retryDeadCleanup(actorId: string, objectKey: string) {
    return prisma.$transaction(async tx => {
      await lockTaskScheduler(tx);
      const rows = await tx.$queryRaw<Array<{ id: string; status: string; fileId: string | null; installationId: string }>>`
        SELECT id, status, "fileId", "installationId" FROM public.plugin_file_cleanup WHERE "objectKey" = ${objectKey} FOR UPDATE`;
      const row = rows[0];
      if (!row || row.status !== 'DEAD') throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      const operationCleanup = await tx.pluginFileCleanup.findUniqueOrThrow({ where: { id: row.id } });
      if (operationCleanup.operationId) await hostCapabilityAdapters().requirePluginAction(tx, row.installationId, { type: 'admin', id: actorId }, 'storage.delete');
      const now = await taskDatabaseTime(tx);
      await tx.pluginFileCleanup.update({ where: { id: row.id }, data: {
        status: 'PENDING', attempts: 0, nextAttemptAt: now, claimToken: null, leaseUntil: null,
      } });
      const cleanup = await tx.pluginFileCleanup.findUniqueOrThrow({ where: { id: row.id } });
      if (cleanup.operationId) await tx.pluginFileOperation.updateMany({ where: { id: cleanup.operationId }, data: { status: 'PENDING', lastError: null, completedAt: null } });
      await AdminAuditService.record(tx, { actorId, action: 'PLUGIN_FILE_CLEANUP_RETRIED', targetType: 'plugin', targetId: row.installationId,
        summary: { objectKey, fileId: row.fileId } });
      return { objectKey, action: 'retry' as const, status: 'PENDING' };
    });
  }

  /**
   * Releases the quota of a dead cleanup row whose remote object is gone.
   *
   * The object store decides: a present object is refused, so the debt is not
   * written off while the bytes are still stored. An absent object is resolved
   * with the same quota arithmetic as the successful cleanup path, in one
   * transaction. The quota is never released when the store cannot answer.
   */
  async releaseDeadCleanup(actorId: string, objectKey: string) {
    const queued = await prisma.pluginFileCleanup.findUnique({ where: { objectKey } });
    if (!queued || queued.status !== 'DEAD') throw new ApiError('PLUGIN_FILE_NOT_FOUND');
    if (queued.operationId) await prisma.$transaction(tx => hostCapabilityAdapters().requirePluginAction(tx, queued.installationId, { type: 'admin', id: actorId }, 'storage.delete'));
    let present: { size: number } | null;
    try {
      const signal = AbortSignal.timeout(15_000);
      present = await untilAbort(this.store.head(objectKey, signal), signal);
    } catch { throw new ApiError('UPLOAD_STORAGE_UNAVAILABLE'); }
    if (present) throw new ApiError('PLUGIN_FILE_CLEANUP_OBJECT_PRESENT');
    return prisma.$transaction(async tx => {
      await lockTaskScheduler(tx);
      const rows = await tx.$queryRaw<Array<{ id: string; status: string; fileId: string | null; installationId: string }>>`
        SELECT id, status, "fileId", "installationId" FROM public.plugin_file_cleanup WHERE "objectKey" = ${objectKey} FOR UPDATE`;
      const row = rows[0];
      if (!row || row.status !== 'DEAD') throw new ApiError('PLUGIN_FILE_NOT_FOUND');
      const operationCleanup = await tx.pluginFileCleanup.findUniqueOrThrow({ where: { id: row.id } });
      if (operationCleanup.operationId) await hostCapabilityAdapters().requirePluginAction(tx, row.installationId, { type: 'admin', id: actorId }, 'storage.delete');
      if (row.fileId) {
        const file = await tx.pluginFile.findUnique({ where: { id: row.fileId } });
        if (file) {
          await lockQuotas(tx, file.installationId, file.ownerType, file.ownerId, false);
          for (const key of [{ installationId: file.installationId, ownerType: 'INSTALLATION', ownerId: '' }, { installationId: file.installationId, ownerType: file.ownerType, ownerId: file.ownerId }]) {
            await tx.pluginStorageQuota.updateMany({ where: key, data: { reservedBytes: { decrement: file.reservedBytes }, usedBytes: { decrement: file.sizeBytes } } });
          }
          await tx.pluginFile.delete({ where: { id: file.id } });
        }
      }
      const cleanup = await tx.pluginFileCleanup.findUniqueOrThrow({ where: { id: row.id } });
      if (cleanup.operationId) await tx.pluginFileOperation.updateMany({ where: { id: cleanup.operationId }, data: { status: 'DELETED', lastError: null, completedAt: await taskDatabaseTime(tx), result: { erasureScope: 'active-object' } } });
      await tx.pluginFileCleanup.delete({ where: { id: row.id } });
      await AdminAuditService.record(tx, { actorId, action: 'PLUGIN_FILE_CLEANUP_RELEASED', targetType: 'plugin', targetId: row.installationId,
        summary: { objectKey, fileId: row.fileId } });
      return { objectKey, action: 'release' as const, status: 'RELEASED' };
    });
  }
}

export const pluginStorage = new PluginStorageService();

export function createStorageApi(installationId: string): PluginStorage {
  const authorize = (options?: PluginStorageOptions): StorageAuthorization => {
    const hasOwner = !!options && Object.hasOwn(options, 'owner');
    const selected = options?.owner ? Object.freeze({ ...options.owner }) : options?.owner;
    const callerSignal = options?.signal;
    return async tx => {
      const scope = await assertTaskOperation(tx, installationId);
      let principal = scope.principal;
      if (hasOwner) {
        if (scope.request || scope.principal || !scope.claim) throw new ApiError('PLUGIN_TASK_PRINCIPAL_OVERRIDE_FORBIDDEN');
        if (!selected || !['customer', 'admin'].includes(selected.type) || typeof selected.id !== 'string' || !selected.id || selected.id.length > 128
          || Object.keys(selected).sort().join(',') !== 'id,type') throw new ApiError('PLUGIN_TASK_PRINCIPAL_INVALID');
        await validateTaskPrincipal(tx, installationId, selected);
        principal = selected;
        await AdminAuditService.record(tx, { actorId: scope.actorId, action: 'PLUGIN_STORAGE_PRINCIPAL_BOUND', targetType: 'plugin-task', targetId: scope.claim.task.id,
          summary: { installationId, principal: { type: principal.type, id: principal.id }, claimId: scope.claim.claimId } });
      }
      if (!principal) throw new ApiError('PLUGIN_TASK_PRINCIPAL_REQUIRED');
      return { installationId, principal, generation: scope.generation,
        signal: AbortSignal.any([...(scope.signal ? [scope.signal] : []), ...(callerSignal ? [callerSignal] : [])]) };
    };
  };
  return { handoffs: createHandoffs(installationId, pluginStorage),
    put: input => pluginStorage.put(authorize(input), input.content, input.contentType),
    get: (reference, options) => pluginStorage.get(authorize(options), reference),
    readUrl: (reference, options) => pluginStorage.readUrl(authorize(options), reference),
    publish: reference => pluginStorage.publish(authorize(), reference),
    unpublish: reference => pluginStorage.unpublish(authorize(), reference),
    publicUrl: publicationId => pluginStorage.publicUrl(installationId, publicationId),
    retain: (reference, key) => pluginStorage.reference(authorize(), reference, key, true),
    release: (reference, key) => pluginStorage.reference(authorize(), reference, key, false),
    delete: (reference, input) => pluginStorage.deleteFile(authorize(), reference, input?.idempotencyKey),
    deletion: operationId => pluginStorage.deletion(authorize(), operationId) };
}

export { fileUrlSecret } from './grants';
