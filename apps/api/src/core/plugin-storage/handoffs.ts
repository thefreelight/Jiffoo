import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { PluginFileReference, PluginStorageHandoffs } from '@jiffoo/shared';
import { prisma } from '@/config/database';
import { env } from '@/config/env';
import { ApiError } from '@/utils/api-errors';
import { hostCapabilityAdapters } from '@/core/extensions/host-capabilities/service';
import { PluginStorageAdmissionService } from '@/core/extensions/runtime/storage-admission-service';
import { assertTaskOperation, lockTaskScheduler, taskDatabaseTime, validateTaskPrincipal, type TaskTransaction } from '@/core/plugins/tasks';
import type { PluginStorageService } from './service';

const kind = 'HANDOFF_V1';
const lifetimeMs = 86_400_000;
function unavailable(): never { throw new ApiError('PLUGIN_FILE_NOT_FOUND'); }

// The caller always supplies the local identity through the live host scope.
// A slug selects only the opposite endpoint, never a principal or instance key.
async function endpoints(tx: TaskTransaction, localId: string, slug: string, sending: boolean) {
  const scope = await assertTaskOperation(tx, localId);
  const principal = scope.principal;
  if (!scope.request || scope.claim || principal?.type !== 'admin' || scope.actorId !== principal.id) throw new ApiError('FORBIDDEN');
  if (typeof slug !== 'string' || !/^[a-z][a-z0-9-]{0,79}$/.test(slug)) unavailable();
  const { caller, other } = await PluginStorageAdmissionService.peer(tx, localId, slug);
  if (caller.generation !== scope.generation || caller.zipHash !== scope.zipHash) unavailable();
  const source = sending ? caller : other;
  const target = sending ? other : caller;
  await hostCapabilityAdapters().requirePluginAction(tx, source.id, principal, 'storage.offer');
  await hostCapabilityAdapters().requirePluginAction(tx, target.id, principal, 'storage.receive');
  await validateTaskPrincipal(tx, other.id, principal);
  const inputHash = createHash('sha256').update(JSON.stringify([
    caller.instanceKey, principal.id,
    source.id, source.slug, String(source.generation), target.id, target.slug, String(target.generation),
  ])).digest('hex');
  const now = await taskDatabaseTime(tx);
  const since = new Date(now.getTime() - lifetimeMs);
  const owner = { ownerId: principal.id, ownerType: 'ADMIN', state: 'READY', deletedAt: null, contentType: 'video/mp4' };
  const authority = (endpoint: typeof caller) => ({ installationId: endpoint.id, generation: endpoint.generation, principal, signal: scope.signal });
  if (!scope.open || scope.signal?.aborted) throw new ApiError('PLUGIN_TASK_CLAIM_LOST');
  return {
    source: authority(source), target: authority(target), owner, now,
    where: { installationId: source.id, kind, inputHash, createdAt: { gt: since } },
  };
}
type Pair = Awaited<ReturnType<typeof endpoints>>;

async function sourceFile(tx: TaskTransaction, pair: Pair, reference: string) {
  if (typeof reference !== 'string' || !reference || reference.length > 64) unavailable();
  const file = await tx.pluginFile.findFirst({ where: { ...pair.owner, installationId: pair.source.installationId, id: reference } });
  if (!file?.sha256 || file.sizeBytes <= 0n || file.sizeBytes > BigInt(env.PLUGIN_UPLOAD_MAX_BYTES)) unavailable();
  return { reference, size: Number(file.sizeBytes), sha256: file.sha256, contentType: 'video/mp4' as const };
}

async function receipt(tx: TaskTransaction, pair: Pair, id: string, allowCompleted = false) {
  if (typeof id !== 'string' || !id || id.length > 64) unavailable();
  const row = await tx.pluginFileOperation.findFirst({ where: { ...pair.where, id } });
  if (!row || (!allowCompleted && row.completedAt)) unavailable();
  return row;
}

async function transaction<T>(run: (tx: TaskTransaction) => Promise<T>) {
  return prisma.$transaction(async tx => {
    await lockTaskScheduler(tx);
    return run(tx);
  });
}

// This covers a bounded source read (15s), upload (60s) and metadata work.
// A process crash leaves only a finite claim. No transaction spans remote I/O.
const leaseMs = 90_000;

async function claimCopy(localId: string, sourceSlug: string, id: string) {
  const deadline = Date.now() + leaseMs + 5000;
  let wait = 50;
  for (;;) {
    // All handoff transitions share the storage scheduler's transaction lock.
    const step = await transaction(async tx => {
      const pair = await endpoints(tx, localId, sourceSlug, false);
      const row = await receipt(tx, pair, id);
      const file = await sourceFile(tx, pair, row.fileId);
      if (row.status === 'COPIED') {
        if (typeof row.result !== 'string') unavailable();
        const copy = await tx.pluginFile.findFirst({ where: { ...pair.owner, installationId: localId,
          id: row.result, sha256: file.sha256, sizeBytes: file.size } });
        if (copy) return { state: 'ready', file: { ...file, reference: copy.id } } as const;
        // A removed, unretained copy can be replaced while the offer is live.
      } else if (row.status === 'COPYING') {
        const lease = row.result;
        if (!lease || typeof lease !== 'object' || Array.isArray(lease) || typeof lease.until !== 'number') unavailable();
        if (lease.until > pair.now.getTime()) return { state: 'wait', signal: pair.target.signal } as const;
      } else if (row.status !== 'OFFERED') unavailable();

      const lease = { token: randomUUID(), until: pair.now.getTime() + leaseMs };
      await tx.pluginFileOperation.update({ where: { id }, data: { status: 'COPYING', result: lease } });
      return { state: 'claimed', pair, file, lease } as const;
    });
    if (step.state !== 'wait') return step;
    if (Date.now() >= deadline) throw new ApiError('PLUGIN_TIMEOUT');
    await delay(wait, undefined, { signal: step.signal });
    wait = Math.min(wait * 2, 750);
  }
}

export function createHandoffs(localId: string, storage: PluginStorageService): PluginStorageHandoffs {
  return {
    version: 1,
    async offer({ reference, targetSlug }) {
      return transaction(async tx => {
        const pair = await endpoints(tx, localId, targetSlug, true);
        await sourceFile(tx, pair, reference);
        const existing = await tx.pluginFileOperation.findFirst({
          where: { ...pair.where, fileId: reference, completedAt: null }, select: { id: true },
        });
        if (existing) return existing;
        // Leading @ is outside the deletion API's idempotency-key alphabet.
        return tx.pluginFileOperation.create({ data: {
          installationId: localId, fileId: reference, inputHash: pair.where.inputHash,
          kind, status: 'OFFERED', idempotencyKey: '@handoff:' + randomUUID(), createdAt: pair.now,
        }, select: { id: true } });
      });
    },
    async list({ sourceSlug }) {
      return transaction(async tx => {
        const pair = await endpoints(tx, localId, sourceSlug, false);
        const rows = await tx.$queryRaw<Array<{ id: string; sha256: string; sizeBytes: bigint; createdAt: Date }>>`
          SELECT op.id, f.sha256, f."sizeBytes", op."createdAt"
          FROM public.plugin_file_operations op
          JOIN public.plugin_files f ON f.id = op."fileId" AND f."installationId" = op."installationId"
          WHERE op.kind = ${kind} AND op."installationId" = ${pair.source.installationId}
            AND op."inputHash" = ${pair.where.inputHash} AND op."completedAt" IS NULL AND op."createdAt" > ${pair.where.createdAt.gt}
            AND f."ownerType" = 'ADMIN' AND f."ownerId" = ${pair.owner.ownerId} AND f.state = 'READY'
            AND f."deletedAt" IS NULL AND f."contentType" = 'video/mp4' AND f.sha256 IS NOT NULL
            AND f."sizeBytes" BETWEEN 1 AND ${env.PLUGIN_UPLOAD_MAX_BYTES}
          ORDER BY op."createdAt", op.id LIMIT 100`;
        return { items: rows.map(row => ({ id: row.id, sha256: row.sha256, size: Number(row.sizeBytes),
          contentType: 'video/mp4' as const, createdAt: row.createdAt.toISOString() })) };
      });
    },
    async copy({ sourceSlug, id }) {
      const claim = await claimCopy(localId, sourceSlug, id);
      if (claim.state === 'ready') return claim.file;
      const { lease, file, pair } = claim;
      const fence = { id, kind, status: 'COPYING', completedAt: null, result: { equals: lease } };
      // Recheck the receipt, permissions and owner before and after storage I/O.
      const current = async (tx: TaskTransaction) => {
        const live = await endpoints(tx, localId, sourceSlug, false);
        if (lease.until <= live.now.getTime() || !await tx.pluginFileOperation.findFirst({
          where: { ...live.where, ...fence, fileId: file.reference }, select: { id: true },
        })) unavailable();
        const source = await sourceFile(tx, live, file.reference);
        if (source.sha256 !== file.sha256 || source.size !== file.size) unavailable();
        return live;
      };
      try {
        const bytes = await storage.get(async tx => (await current(tx)).source, file.reference);
        return await storage.put(async tx => (await current(tx)).target, bytes, 'video/mp4',
          async (tx, copy: PluginFileReference) => {
            if (copy.sha256 !== file.sha256 || copy.size !== file.size) unavailable();
            const now = await taskDatabaseTime(tx);
            if (lease.until <= now.getTime()) unavailable();
            const updated = await tx.pluginFileOperation.updateMany({
              where: { ...pair.where, ...fence, createdAt: { gt: new Date(now.getTime() - lifetimeMs) } },
              data: { status: 'COPIED', result: copy.reference },
            });
            if (updated.count !== 1) unavailable();
          });
      } catch (error) {
        // Never release a successor's lease or roll back a committed receipt.
        await transaction(tx => tx.pluginFileOperation.updateMany({
          where: fence, data: { status: 'OFFERED', result: {} },
        }));
        throw error;
      }
    },
    async acknowledge({ sourceSlug, id }) {
      await transaction(async tx => {
        const pair = await endpoints(tx, localId, sourceSlug, false);
        const row = await receipt(tx, pair, id, true);
        if (row.completedAt) return;
        const file = await sourceFile(tx, pair, row.fileId);
        // A recipient may already have retained these bytes under another ID.
        const retained = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT f.id FROM public.plugin_files f
          JOIN public.plugin_file_references r ON r."installationId" = f."installationId" AND r."fileId" = f.id
          WHERE f."installationId" = ${localId} AND f."ownerType" = 'ADMIN' AND f."ownerId" = ${pair.owner.ownerId}
            AND f.state = 'READY' AND f."deletedAt" IS NULL AND f."contentType" = 'video/mp4'
            AND f.sha256 = ${file.sha256} AND f."sizeBytes" = ${file.size} AND r.status = 'ACTIVE'
          LIMIT 1`;
        if (!retained.length) unavailable();
        await tx.pluginFileOperation.update({ where: { id }, data: { status: 'ACKNOWLEDGED', completedAt: pair.now } });
      });
    },
  };
}
