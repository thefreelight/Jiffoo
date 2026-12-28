import type { prisma } from '@/config/database';
import { ApiError } from '@/utils/api-errors';
import { pluginSigningError } from './plugin-signing-policy';

type Transaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** Public current-installation projection, sharing the lifecycle row lock. */
export class PluginStorageAdmissionService {
  /** Resolve a peer only in the caller's instance, under the lifecycle locks. */
  static async peer(tx: Transaction, installationId: string, slug: string) {
    const caller = await this.current(tx, installationId);
    const peer = await tx.pluginInstallation.findUnique({
      where: { pluginSlug_instanceKey: { pluginSlug: slug, instanceKey: caller.instanceKey } }, select: { id: true },
    });
    if (!peer || peer.id === caller.id) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
    const other = await this.current(tx, peer.id);
    if (other.instanceKey !== caller.instanceKey || other.slug !== slug) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
    return { caller, other };
  }

  static async current(tx: Transaction, installationId: string) {
    await tx.$queryRaw`SELECT id FROM public.plugin_installations WHERE id = ${installationId} FOR SHARE`;
    const row = await tx.pluginInstallation.findUnique({ where: { id: installationId }, include: { plugin: true } });
    if (!row?.enabled || row.deletedAt || row.plugin.deletedAt || !row.plugin.zipHash || pluginSigningError(row.plugin)) throw new ApiError('PLUGIN_FILE_NOT_FOUND');
    // The service dependency graph publishes the derived availability of the
    // installation: it cannot serve while one of the providers it depends on
    // is unavailable.
    if (row.taskDependencyUnavailable) throw new ApiError('PLUGIN_SERVICE_DEPENDENCY_UNAVAILABLE');
    if (await tx.pluginMigrationOperation.findFirst({ where: { slug: row.pluginSlug, phase: { in: ['PAUSING', 'MIGRATING', 'PUBLISHING', 'NEEDS_RECOVERY'] } } })) throw new ApiError('PLUGIN_MAINTENANCE');
    return { id: row.id, slug: row.pluginSlug, instanceKey: row.instanceKey, generation: row.protectionGeneration, zipHash: row.plugin.zipHash };
  }
}
