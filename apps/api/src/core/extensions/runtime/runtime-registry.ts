import type { PluginInstall, PluginInstallation } from '@prisma/client';
import { prisma } from '@/config/database';
import { validateInstanceKeyFormat } from '@/core/extensions/shared/utils';
import { ApiError } from '@/utils/api-errors';

/**
 * Validate instanceKey format (delegates to utils for consistency)
 */
export function validateInstanceKey(instanceKey: string): void {
  if (instanceKey !== 'default') {
    throw Object.assign(new ApiError('UPDATE_ERROR'), { message: 'Only the default plugin instance is supported' });
  }
  validateInstanceKeyFormat(instanceKey);
}

// ============================================================================
// Plugin Package Operations (PluginInstall table)
// ============================================================================

/**
 * Get plugin package by slug (excludes soft-deleted)
 */
export async function getPluginPackage(slug: string): Promise<PluginInstall | null> {
  const plugin = await prisma.pluginInstall.findUnique({
    where: { slug },
  });

  // Filter out soft-deleted plugins
  if (plugin && plugin.deletedAt) {
    return null;
  }

  return plugin;
}

// ============================================================================
// Plugin Instance Operations (PluginInstallation table)
// ============================================================================

/**
 * Get plugin instance by installationId
 */
export async function getInstanceById(installationId: string): Promise<PluginInstallation | null> {
  return prisma.pluginInstallation.findUnique({
    where: { id: installationId },
  });
}

/**
 * Get plugin instance by slug and instanceKey
 */
export async function getInstanceByKey(slug: string, instanceKey: string): Promise<PluginInstallation | null> {
  validateInstanceKey(instanceKey);
  return prisma.pluginInstallation.findUnique({
    where: {
      pluginSlug_instanceKey: {
        pluginSlug: slug,
        instanceKey,
      },
    },
  });
}

/**
 * Get all instances for a plugin (excluding soft-deleted)
 */
export async function getPluginInstances(slug: string): Promise<PluginInstallation[]> {
  return prisma.pluginInstallation.findMany({
    where: {
      pluginSlug: slug,
      instanceKey: 'default',
      deletedAt: null,
    },
    orderBy: { createdAt: 'asc' },
  });
}
