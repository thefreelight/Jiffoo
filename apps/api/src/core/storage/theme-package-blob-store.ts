import { prisma } from '@/config/database';
import { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { ApiError } from '@/utils/api-errors';

export type ThemePackageBlobMetadata = { themeSlug: string; packageHash: string; sizeBytes: number; actualBytes: number };

type Transaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export const themePackageBlobStore = {
  async put(tx: Transaction, slug: string, packageHash: string, bytes: Buffer): Promise<void> {
    await tx.themePackageBlob.upsert({
      where: { themeSlug_packageHash: { themeSlug: slug, packageHash } },
      create: { themeSlug: slug, packageHash, bytes: Uint8Array.from(bytes), sizeBytes: bytes.length }, update: {},
    });
  },
  get: (slug: string, packageHash: string) => prisma.themePackageBlob.findUnique({ where: { themeSlug_packageHash: { themeSlug: slug, packageHash } } }),
  async retainBuiltinUpgrade(tx: Transaction, slug: string, previousHash: string, nextHash: string): Promise<void> {
    const previous = await tx.themePackageBlob.findUnique({ where: { themeSlug_packageHash: { themeSlug: slug, packageHash: previousHash } } });
    if (!previous) throw new ApiError('THEME_PACKAGE_UNAVAILABLE');
    if (previous.sizeBytes !== previous.bytes.length || createHash('sha256').update(previous.bytes).digest('hex') !== previousHash)
      throw new ApiError('THEME_PACKAGE_CORRUPT');
    // Called under the theme operation leases. A reference in activation
    // history or an active pointer pins that exact archive independently.
    await tx.$executeRaw`
      DELETE FROM public.theme_package_blobs b
      WHERE b."themeSlug" = ${slug} AND b."packageHash" NOT IN (${previousHash}, ${nextHash})
      AND NOT EXISTS (SELECT 1 FROM public.theme_active a WHERE a.slug = b."themeSlug" AND a."packageHash" = b."packageHash")
      AND NOT EXISTS (SELECT 1 FROM public.theme_activations a WHERE a.slug = b."themeSlug" AND a."packageHash" = b."packageHash")
    `;
  },
  async headMany(packages: readonly { slug: string; packageHash: string }[]): Promise<ThemePackageBlobMetadata[]> {
    if (!packages.length) return [];
    const identities = packages.map(pkg => Prisma.sql`("themeSlug" = ${pkg.slug} AND "packageHash" = ${pkg.packageHash})`);
    return prisma.$queryRaw<ThemePackageBlobMetadata[]>(Prisma.sql`
      SELECT "themeSlug", "packageHash", "sizeBytes", octet_length(bytes) AS "actualBytes"
      FROM public.theme_package_blobs WHERE ${Prisma.join(identities, ' OR ')}
    `);
  },
};
