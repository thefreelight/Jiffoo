import type { PromotionTransaction } from './service';
import { promotionPublicationSchema } from '@jiffoo/shared';
import { isStoreCurrency, minorToDecimal } from '@/core/shared/money';
import { ApiError } from '@/utils/api-errors';

/** The SDK caller authorizes the actor in this same transaction. */
export async function publishPromotion(tx: PromotionTransaction, owner: { id: string; generation: bigint }, input: unknown) {
  const parsed = promotionPublicationSchema.safeParse(input);
  if (!parsed.success || !isStoreCurrency(parsed.data.currency)) throw new ApiError('VALIDATION_ERROR');
  const terms = parsed.data;
  await tx.$queryRaw`SELECT id FROM public.plugin_installations WHERE id = ${owner.id} FOR SHARE`;
  const instance = await tx.pluginInstallation.findUnique({
    where: { id: owner.id }, include: { plugin: { select: { deletedAt: true } } },
  });
  if (!instance?.enabled || instance.instanceKey !== 'default' || instance.deletedAt || instance.plugin.deletedAt
    || instance.protectionGeneration !== owner.generation) throw new ApiError('PLUGIN_DISABLED');
  const ownerKey = JSON.stringify([instance.pluginSlug, instance.instanceKey]);
  const key = { ownerKey, campaignRef: terms.campaignRef };
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify(['promotion-publication', key])}, 0))::text`;
  const existing = await tx.promotion.findUnique({ where: { ownerKey_campaignRef: key } });
  if ((existing?.version.toString() ?? null) !== terms.expectedVersion) throw new ApiError('QUOTE_CHANGED');
  const data = {
    ...key, scope: terms.scope, installationId: instance.id, eligibilityRevision: terms.eligibilityRevision, code: terms.code, enabled: terms.enabled,
    startsAt: new Date(terms.startsAt), endsAt: terms.endsAt ? new Date(terms.endsAt) : null, currency: terms.currency,
    discountKind: terms.discount.type,
    fixedAmount: terms.discount.type === 'FIXED' ? minorToDecimal(terms.discount.amountMinor, terms.currency) : null,
    rateBps: terms.discount.type === 'PERCENT' ? terms.discount.rateBps : null,
    minEligibleSubtotal: minorToDecimal(terms.minEligibleSubtotalMinor, terms.currency),
    priority: terms.priority, stackable: terms.stackable, totalLimit: terms.totalLimit, perCustomerLimit: terms.perCustomerLimit,
  };
  const stored = existing
    ? await tx.promotion.update({ where: { id: existing.id, version: existing.version }, data: { ...data, version: { increment: 1 } } })
    : await tx.promotion.create({ data });
  return { id: stored.id, version: stored.version.toString() };
}
