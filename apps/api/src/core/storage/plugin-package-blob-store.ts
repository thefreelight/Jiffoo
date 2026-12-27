import { Prisma, type PluginPackageBlob } from '@prisma/client';
import { prisma } from '@/config/database';
import { createHash } from 'node:crypto';
import { ApiError } from '@/utils/api-errors';

type Transaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
export type PluginPackageBlobMetadata = { pluginSlug: string; zipHash: string; sizeBytes: number; actualBytes: number };

export interface PluginPackageBlobStore {
  put(tx: Transaction, slug: string, zipHash: string, bytes: Buffer): Promise<void>;
  get(slug: string, zipHash: string): Promise<PluginPackageBlob | null>;
  headMany(packages: readonly { slug: string; zipHash: string }[]): Promise<PluginPackageBlobMetadata[]>;
  has(slug: string, zipHash: string): Promise<boolean>;
  deleteExcept(tx: Transaction, slug: string, keepHash: string): Promise<void>;
  retainBuiltinUpgrade(tx: Transaction, slug: string, previousHash: string | null, nextHash: string): Promise<void>;
  deleteAll(tx: Transaction, slug: string): Promise<void>;
}

class PostgresPluginPackageBlobStore implements PluginPackageBlobStore {
  async put(tx: Transaction, slug: string, zipHash: string, bytes: Buffer): Promise<void> {
    if (createHash('sha256').update(bytes).digest('hex') !== zipHash) throw new ApiError('PLUGIN_PACKAGE_CORRUPT');
    await tx.pluginPackageBlob.upsert({
      where: { pluginSlug_zipHash: { pluginSlug: slug, zipHash } },
      create: { pluginSlug: slug, zipHash, bytes: Uint8Array.from(bytes), sizeBytes: bytes.length },
      update: {},
    });
    const stored = await tx.pluginPackageBlob.findUniqueOrThrow({ where: { pluginSlug_zipHash: { pluginSlug: slug, zipHash } } });
    if (stored.sizeBytes !== stored.bytes.length || createHash('sha256').update(stored.bytes).digest('hex') !== zipHash) throw new ApiError('PLUGIN_PACKAGE_CORRUPT');
  }

  get(slug: string, zipHash: string): Promise<PluginPackageBlob | null> {
    return prisma.pluginPackageBlob.findUnique({
      where: { pluginSlug_zipHash: { pluginSlug: slug, zipHash } },
    });
  }

  async headMany(packages: readonly { slug: string; zipHash: string }[]): Promise<PluginPackageBlobMetadata[]> {
    if (!packages.length) return [];
    // octet_length reads the stored bytea size without transferring archive bytes.
    const identities = packages.map(pkg => Prisma.sql`("pluginSlug" = ${pkg.slug} AND "zipHash" = ${pkg.zipHash})`);
    return prisma.$queryRaw<PluginPackageBlobMetadata[]>(Prisma.sql`
      SELECT "pluginSlug", "zipHash", "sizeBytes", octet_length(bytes) AS "actualBytes"
      FROM public.plugin_package_blobs WHERE ${Prisma.join(identities, ' OR ')}
    `);
  }

  async has(slug: string, zipHash: string): Promise<boolean> {
    return (await prisma.pluginPackageBlob.count({ where: { pluginSlug: slug, zipHash } })) > 0;
  }

  async deleteExcept(tx: Transaction, slug: string, keepHash: string): Promise<void> {
    await tx.pluginPackageBlob.deleteMany({ where: { pluginSlug: slug, zipHash: { not: keepHash } } });
  }

  async retainBuiltinUpgrade(tx: Transaction, slug: string, previousHash: string | null, nextHash: string): Promise<void> {
    if (!previousHash) throw new ApiError('PLUGIN_PACKAGE_UNAVAILABLE');
    const previous = await tx.pluginPackageBlob.findUnique({ where: { pluginSlug_zipHash: { pluginSlug: slug, zipHash: previousHash } } });
    if (!previous) throw new ApiError('PLUGIN_PACKAGE_UNAVAILABLE');
    if (previous.sizeBytes !== previous.bytes.length || createHash('sha256').update(previous.bytes).digest('hex') !== previousHash)
      throw new ApiError('PLUGIN_PACKAGE_CORRUPT');
    // The stopped native update snapshot protects the full pre-update set. In
    // the live store, keep the adjacent rollback version and durable references.
    await tx.$executeRaw`
      DELETE FROM public.plugin_package_blobs b
      WHERE b."pluginSlug" = ${slug} AND b."zipHash" NOT IN (${previousHash}, ${nextHash})
      AND NOT EXISTS (SELECT 1 FROM public.plugin_migration_operations o
        WHERE o.slug = b."pluginSlug" AND (o."packageHash" = b."zipHash" OR o."expectedInstall"->>'zipHash' = b."zipHash"))
      AND NOT EXISTS (SELECT 1 FROM public.plugin_page_sessions s
        JOIN public.plugin_installations i ON i.id = s."installationId"
        WHERE i."pluginSlug" = b."pluginSlug" AND s."zipHash" = b."zipHash"
        AND s."revokedAt" IS NULL AND s."expiresAt" > CURRENT_TIMESTAMP)
      AND NOT EXISTS (SELECT 1 FROM public.plugin_tasks t
        JOIN public.plugin_installations i ON i.id = t."installationId"
        LEFT JOIN public.plugin_task_final_failures f ON f."taskId" = t.id
        WHERE i."pluginSlug" = b."pluginSlug" AND (t."zipHash" = b."zipHash" OR f."zipHash" = b."zipHash"))
    `;
  }

  async deleteAll(tx: Transaction, slug: string): Promise<void> {
    await tx.pluginPackageBlob.deleteMany({ where: { pluginSlug: slug } });
  }
}

export const pluginPackageBlobStore: PluginPackageBlobStore = new PostgresPluginPackageBlobStore();
