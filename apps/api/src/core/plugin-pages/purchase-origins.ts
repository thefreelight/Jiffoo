import { prisma } from '@/config/database';
import { ApiError } from '@/utils/api-errors';
import { currentPage, type PageTransaction } from './sessions';
import { z } from 'zod';
import { confirmationDigest } from '@/core/shared/confirmation-digest';

const offer = z.array(z.object({
  productId: z.string().min(1).max(200), variantId: z.string().min(1).max(200),
  quantity: z.number().int().min(1).max(999),
}).strict()).min(1).max(100);
type Offer = Array<{ productId: string; variantId: string; quantity: number }>;

function resolveOffer(installation: { configJson: unknown; grantedPermissions: unknown }, offerRef: string): Offer {
  if (!Array.isArray(installation.grantedPermissions) || !installation.grantedPermissions.includes('commerce:purchase')) {
    throw new ApiError('FORBIDDEN');
  }
  const configuration = installation.configJson as { commercePurchaseOffers?: Record<string, unknown> } | null;
  const entries = configuration?.commercePurchaseOffers;
  if (!entries || !Object.hasOwn(entries, offerRef)) throw new ApiError('NOT_FOUND');
  const parsed = offer.safeParse(entries[offerRef]);
  if (!parsed.success) throw new ApiError('VALIDATION_ERROR');
  return parsed.data.map(row => ({ productId: row.productId!, variantId: row.variantId!, quantity: row.quantity! }));
}

export async function proposePurchaseOrigin(tx: PageTransaction, installationId: string, generation: bigint,
  customerId: string, input: { offerRef: string; externalReference: string }) {
  const parsed = z.object({ offerRef: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/),
    externalReference: z.string().trim().min(1).max(200) }).strict().parse(input);
  await tx.$queryRaw`SELECT id FROM public.plugin_installations WHERE id = ${installationId} FOR SHARE`;
  const installation = await tx.pluginInstallation.findUnique({ where: { id: installationId }, include: { plugin: true } });
  const customer = await tx.user.findUnique({ where: { id: customerId }, select: { role: true, isActive: true, closedAt: true } });
  if (!installation?.enabled || installation.deletedAt || installation.plugin.deletedAt || installation.protectionGeneration !== generation
    || customer?.role !== 'USER' || !customer.isActive || customer.closedAt) throw new ApiError('FORBIDDEN');
  const items = resolveOffer(installation, parsed.offerRef);
  const hash = Buffer.from(confirmationDigest(items), 'hex');
  const key = { pluginSlug: installation.pluginSlug, externalReference: parsed.externalReference };
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['purchase-proposal', key.pluginSlug, key.externalReference])}, 0))::text`;
  const existing = await tx.pluginPurchaseOrigin.findUnique({ where: { pluginSlug_externalReference: key } });
  if (existing) {
    if (existing.customerId !== customerId || existing.installationId !== installationId || existing.generation !== generation
      || existing.offerRef !== parsed.offerRef || !existing.offerDigest || !Buffer.from(existing.offerDigest).equals(hash)) {
      throw new ApiError('ORDER_IDEMPOTENCY_CONFLICT');
    }
    return { id: existing.id, items, expiresAt: existing.expiresAt.toISOString() };
  }
  const now = (await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`)[0].now;
  const origin = await tx.pluginPurchaseOrigin.create({ data: { ...key, kind: 'SERVICE_OFFER', contractVersion: 1,
    installationId, generation, customerId, offerRef: parsed.offerRef, offerDigest: hash,
    expiresAt: new Date(now.getTime() + 24 * 60 * 60_000) } });
  return { id: origin.id, items, expiresAt: origin.expiresAt.toISOString() };
}

/** Installation locks precede attribution locks, matching lifecycle admission. */
export async function validatePurchaseOrigin(tx: PageTransaction, id: string, customerId: string, items: Offer) {
  const candidate = await tx.pluginPurchaseOrigin.findUnique({ where: { id } });
  if (!candidate?.installationId) throw new ApiError('VALIDATION_ERROR');
  await tx.$queryRaw`SELECT id FROM public.plugin_installations WHERE id = ${candidate.installationId} FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM public.plugin_purchase_origins WHERE id = ${id} FOR UPDATE`;
  const origin = await tx.pluginPurchaseOrigin.findUnique({ where: { id } });
  const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`)[0].now;
  if (!origin || origin.customerId !== customerId || origin.orderId || origin.expiresAt <= now) throw new ApiError('VALIDATION_ERROR');
  if (origin.kind === 'SERVICE_OFFER') {
    const installation = await tx.pluginInstallation.findUnique({ where: { id: candidate.installationId }, include: { plugin: true } });
    if (!installation?.enabled || installation.deletedAt || installation.plugin.deletedAt || installation.protectionGeneration !== origin.generation
      || origin.installationId !== installation.id || !origin.offerRef || origin.contractVersion !== 1) throw new ApiError('QUOTE_CHANGED');
    const expected = resolveOffer(installation, origin.offerRef);
    const selected = items.map(({ productId, variantId, quantity }) => ({ productId, variantId, quantity }));
    const desired = confirmationDigest(expected);
    if (confirmationDigest(selected) !== desired || !origin.offerDigest || Buffer.from(origin.offerDigest).toString('hex') !== desired) throw new ApiError('QUOTE_CHANGED');
    return;
  }
  if (!origin.pageId) throw new ApiError('VALIDATION_ERROR');
  const { installation, page } = await currentPage(tx, origin.pluginSlug, 'shop', origin.pageId);
  if (installation.id !== origin.installationId || installation.protectionGeneration !== origin.generation || page.path !== origin.canonicalPath) throw new ApiError('VALIDATION_ERROR');
}

export async function bindPurchaseOrigin(tx: PageTransaction, id: string, customerId: string, orderId: string, items: Offer = []) {
  await validatePurchaseOrigin(tx, id, customerId, items);
  await tx.pluginPurchaseOrigin.update({ where: { id }, data: { orderId } });
}

export async function purchaseReturnTarget(orderId: string, customerId: string) {
  return prisma.$transaction(async tx => {
    const origin = await tx.pluginPurchaseOrigin.findUnique({ where: { orderId } });
    if (!origin?.installationId || origin.customerId !== customerId || !origin.pageId || origin.kind !== 'PAGE') return undefined;
    try {
      const { installation, page } = await currentPage(tx, origin.pluginSlug, 'shop', origin.pageId);
      if (installation.id !== origin.installationId || installation.protectionGeneration !== origin.generation || page.path !== origin.canonicalPath) return undefined;
      return { path: `/apps/${origin.pluginSlug}${page.path === '/' ? '' : page.path}`, title: page.title };
    } catch (error) {
      if (error instanceof ApiError && ['NOT_FOUND', 'PLUGIN_MAINTENANCE'].includes(error.code)) return undefined;
      throw error;
    }
  });
}
