import { Prisma } from '@prisma/client';
import { promotionV1Methods, type PromotionV1Input } from '@jiffoo/shared';
import { prisma } from '@/config/database';
import { qualifyPromotion } from './qualification';
import { decimalToMinor, minorToDecimal } from '@/core/shared/money';
import { ApiError } from '@/utils/api-errors';

export type PromotionLine = PromotionV1Input['lines'][number];
export type PromotionBuyer = { userId?: string; emailVerified?: boolean };
export type PromotionAllocation = { lineId: string; amountMinor: number };
export type PromotionPricing = {
  discountMinor: number;
  lineDiscounts: Record<string, number>;
  promotions: Array<{
    id: string; version: string; installationId: string; generation: string;
    allocation: PromotionAllocation[]; discountMinor: number;
  }>;
};

const promotionOrder = (left: { priority: number; id: string }, right: { priority: number; id: string }) =>
  right.priority - left.priority || left.id.localeCompare(right.id);

export function allocatePromotion(amount: bigint, lines: Array<{ lineId: string; capacity: bigint }>): PromotionAllocation[] {
  const total = lines.reduce((sum, line) => sum + line.capacity, 0n);
  if (amount <= 0n || total <= 0n) return [];
  if (amount > total) throw new ApiError('VALIDATION_ERROR');
  const ranked = lines.filter(line => line.capacity > 0n).map(line => ({
    lineId: line.lineId, amount: amount * line.capacity / total, remainder: amount * line.capacity % total,
  })).sort((a, b) => a.remainder === b.remainder ? a.lineId.localeCompare(b.lineId) : a.remainder > b.remainder ? -1 : 1);
  const spare = Number(amount - ranked.reduce((sum, line) => sum + line.amount, 0n));
  for (let index = 0; index < spare; index++) ranked[index].amount++;
  return ranked.filter(line => line.amount > 0n).map(line => ({
    lineId: line.lineId, amountMinor: toSafeMinor(line.amount),
  })).sort((a, b) => a.lineId.localeCompare(b.lineId));
}

function toSafeMinor(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new ApiError('VALIDATION_ERROR');
  return Number(value);
}

function eligibleAt(row: { enabled: boolean; currency: string; startsAt: Date; endsAt: Date | null }, currency: string, time: Date) {
  return row.enabled && row.currency === currency && row.startsAt <= time && (!row.endsAt || row.endsAt > time);
}

function allocatedSlots(promotionId: string) {
  return { promotionId, status: { in: ['RESERVED', 'CONSUMED'] as Array<'RESERVED' | 'CONSUMED'> } };
}

export async function pricePromotions(input: {
  codes?: string[]; currency: string; buyer: PromotionBuyer; lines: PromotionLine[];
}): Promise<PromotionPricing> {
  const result: PromotionPricing = { discountMinor: 0, lineDiscounts: Object.create(null) as Record<string, number>, promotions: [] };
  if (!input.codes?.length) return result;
  const codes = input.codes.map(code => code.trim().toUpperCase());
  if (codes.length > 20 || new Set(codes).size !== codes.length || codes.some(code => !code || code.length > 256)) {
    throw new ApiError('VALIDATION_ERROR');
  }
  const rows = await prisma.promotion.findMany({
    where: { code: { in: codes } },
    include: { installation: { include: { plugin: { select: { deletedAt: true } } } } },
  });
  if (rows.length !== codes.length || rows.length > 1 && rows.some(row => !row.stackable)) throw new ApiError('QUOTE_CHANGED');
  const available = new Map(input.lines.map(line => [line.lineId, BigInt(line.unitPriceMinor) * BigInt(line.quantity)]));
  if (available.size !== input.lines.length) throw new ApiError('VALIDATION_ERROR');
  const now = new Date();
  let totalDiscount = 0n;
  for (const row of rows.sort(promotionOrder)) {
    const installation = row.installation;
    if (!eligibleAt(row, input.currency, now) || !installation?.enabled || installation.instanceKey !== 'default'
      || installation.deletedAt || installation.plugin.deletedAt || row.perCustomerLimit !== null && !(input.buyer.userId && input.buyer.emailVerified)) {
      throw new ApiError('QUOTE_CHANGED');
    }
    const active = allocatedSlots(row.id);
    if (row.totalLimit !== null && await prisma.promotionRedemption.count({ where: active }) >= row.totalLimit
      || row.perCustomerLimit !== null && await prisma.promotionRedemption.count({ where: { ...active, eligibilityUserId: input.buyer.userId } }) >= row.perCustomerLimit) {
      throw new ApiError('QUOTE_CHANGED');
    }
    const request = promotionV1Methods.qualify.input.parse({
      campaignRef: row.campaignRef, eligibilityRevision: row.eligibilityRevision, currency: input.currency,
      audience: input.buyer.userId ? input.buyer.emailVerified ? 'verified-account' : 'account' : 'guest',
      customerId: input.buyer.userId, lines: input.lines,
    });
    const raw = await qualifyPromotion(installation.pluginSlug, request);
    const decision = promotionV1Methods.qualify.output.parse(raw);
    const currentInstallation = await prisma.pluginInstallation.findUnique({
      where: { id: installation.id }, select: { protectionGeneration: true, enabled: true, deletedAt: true },
    });
    if (!currentInstallation?.enabled || currentInstallation.deletedAt
      || currentInstallation.protectionGeneration !== installation.protectionGeneration
      || decision.eligibilityRevision !== row.eligibilityRevision
      || new Set(decision.eligibleLineIds).size !== decision.eligibleLineIds.length
      || decision.eligibleLineIds.some(id => !available.has(id))) throw new ApiError('QUOTE_CHANGED');
    const eligible = decision.eligibleLineIds.map(lineId => ({ lineId, capacity: available.get(lineId)! }));
    const subtotal = eligible.reduce((sum, line) => sum + line.capacity, 0n);
    if (subtotal < BigInt(decimalToMinor(row.minEligibleSubtotal.toString(), input.currency))) throw new ApiError('QUOTE_CHANGED');
    const proposed = row.discountKind === 'FIXED'
      ? BigInt(decimalToMinor(row.fixedAmount!.toString(), input.currency))
      : subtotal * BigInt(row.rateBps!) / 10000n;
    const discount = proposed > subtotal ? subtotal : proposed;
    const allocation = allocatePromotion(discount, eligible);
    if (!allocation.length) throw new ApiError('QUOTE_CHANGED');
    for (const { lineId, amountMinor } of allocation) {
      available.set(lineId, available.get(lineId)! - BigInt(amountMinor));
      result.lineDiscounts[lineId] = toSafeMinor(BigInt(Object.hasOwn(result.lineDiscounts, lineId) ? result.lineDiscounts[lineId] : 0) + BigInt(amountMinor));
    }
    totalDiscount += discount;
    result.promotions.push({
      id: row.id, version: row.version.toString(), installationId: installation.id,
      generation: installation.protectionGeneration.toString(), allocation, discountMinor: toSafeMinor(discount),
    });
  }
  result.discountMinor = toSafeMinor(totalDiscount);
  return result;
}

export type PromotionTransaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export async function reservePromotions(tx: PromotionTransaction, input: {
  orderId: string; buyer: PromotionBuyer; pricing: PromotionPricing; currency: string;
}): Promise<void> {
  const { promotions } = input.pricing;
  if (!promotions.length) return;
  const ids = promotions.map(promotion => promotion.id).sort();
  const installationIds = [...new Set(promotions.map(promotion => promotion.installationId))].sort();
  await tx.$queryRaw`SELECT id FROM public.plugin_installations WHERE id IN (${Prisma.join(installationIds)}) ORDER BY id FOR SHARE`;
  await tx.$queryRaw`SELECT id FROM public.promotions WHERE id::text IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
  const customer = input.buyer.userId && await tx.user.findUnique({
    where: { id: input.buyer.userId }, select: { isActive: true, emailVerified: true, closedAt: true, removedAt: true },
  });
  const eligibleUserId = customer && customer.isActive && customer.emailVerified && !customer.closedAt && !customer.removedAt
    ? input.buyer.userId : undefined;
  for (const staged of promotions) {
    const row = await tx.promotion.findUnique({ where: { id: staged.id },
      include: { installation: { include: { plugin: { select: { deletedAt: true } } } } } });
    if (!row || !eligibleAt(row, input.currency, now) || row.version.toString() !== staged.version
      || !row.installation?.enabled || row.installation.deletedAt || row.installation.plugin.deletedAt
      || row.installation.id !== staged.installationId || row.installation.protectionGeneration.toString() !== staged.generation
      || row.perCustomerLimit !== null && !eligibleUserId) throw new ApiError('QUOTE_CHANGED');
    const active = allocatedSlots(row.id);
    if (row.totalLimit !== null && await tx.promotionRedemption.count({ where: active }) >= row.totalLimit
      || row.perCustomerLimit !== null && await tx.promotionRedemption.count({ where: { ...active, eligibilityUserId: eligibleUserId } }) >= row.perCustomerLimit) {
      throw new ApiError('QUOTE_CHANGED');
    }
    await tx.promotionRedemption.create({ data: {
      orderId: input.orderId, promotionId: row.id, promotionVersion: row.version, eligibilityUserId: eligibleUserId,
      currency: input.currency, discountAmount: minorToDecimal(staged.discountMinor, input.currency),
      allocation: staged.allocation,
    } });
  }
}

export type RedemptionWriter = Pick<PromotionTransaction, 'promotionRedemption'>;

export async function consumePromotionReservations(tx: RedemptionWriter, orderId: string, captureId: string, resolvedAt: Date) {
  await tx.promotionRedemption.updateMany({ where: { orderId, status: 'RESERVED' }, data: { status: 'CONSUMED', resolvedAt, captureId } });
}

export async function releasePromotionReservations(tx: RedemptionWriter, orderId: string, resolvedAt: Date) {
  await tx.promotionRedemption.updateMany({ where: { orderId, status: 'RESERVED' }, data: { status: 'RELEASED', resolvedAt } });
}
