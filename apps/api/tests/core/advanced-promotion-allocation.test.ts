import { beforeEach, describe, expect, it, vi } from 'vitest';
import { originalUnits } from '@/core/order/unit-finance';
import { pricePromotions } from '@/core/promotion/service';

const f = vi.hoisted(() => ({ promotions: vi.fn(), scope: vi.fn(), qualify: vi.fn() }));
vi.mock('@/config/database', () => ({ prisma: {
  promotion: { findMany: f.promotions },
  promotionRedemption: { count: async () => 0 },
  pluginInstallation: { findUnique: async () => ({ enabled: true, protectionGeneration: 1n }) },
  productVariant: { findMany: async () => [
    { id: 'variant-a', skuCode: 'SKU-A', product: { categoryId: 'category-a', spuCode: 'SPU-A' } },
    { id: 'variant-b', skuCode: 'SKU-B', product: { categoryId: 'category-b', spuCode: 'SPU-B' } },
  ] },
} }));
vi.mock('@/core/promotion/qualification', () => ({ qualifyPromotion: f.qualify, qualifyScopedPromotion: f.scope }));
vi.mock('@/infra/shared-protection', () => ({ SharedProtectionUnavailable: class extends Error {} }));

const lines = [
  { lineId: 'a', productId: 'product-a', variantId: 'variant-a', quantity: 3, unitPriceMinor: 100 },
  { lineId: 'b', productId: 'product-b', variantId: 'variant-b', quantity: 1, unitPriceMinor: 100 },
];
const input = { codes: ['TEST'], currency: 'USD', buyer: {}, lines };

function promotion(scope: string) {
  f.promotions.mockResolvedValue([{
    scope, id: 'promotion', ownerKey: 'owner', enabled: true, currency: 'USD', startsAt: new Date(0), endsAt: null,
    campaignRef: 'campaign', eligibilityRevision: 'revision', discountKind: 'FIXED', fixedAmount: '1.01',
    minEligibleSubtotal: '0', version: 1n, priority: 1, stackable: false, totalLimit: null, perCustomerLimit: null,
    installation: { id: 'instance', pluginSlug: 'fixture', instanceKey: 'default', enabled: true, protectionGeneration: 1n, plugin: {} },
  }]);
}

describe('advanced promotion monetary allocations', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    f.qualify.mockResolvedValue({ eligibleLineIds: ['a'], eligibilityRevision: 'revision' });
    f.scope.mockResolvedValue({
      eligibleLineIds: ['a'], eligibilityRevision: 'revision',
      selectedUnits: [{ lineId: 'a', ordinal: 1 }, { lineId: 'a', ordinal: 3 }],
      maxEligibleQuantityBySku: { 'variant-a': 2 },
    });
  });

  it('splits an order discount across the approved whole merchandise base', async () => {
    promotion('ORDER');
    const priced = await pricePromotions(input);
    expect(priced.lineDiscounts).toEqual({ a: 76, b: 25 });
    expect(priced.promotions[0]!.units?.reduce((sum, row) => sum + row.amountMinor, 0)).toBe(101);
  });

  it('keeps a line offer on eligible lines', async () => {
    promotion('ORDER_ITEM');
    const priced = await pricePromotions(input);
    expect(priced.lineDiscounts).toEqual({ a: 101 });
    expect(priced.promotions[0]!.units?.map(unit => unit.amountMinor)).toEqual([34, 34, 33]);
  });

  it('does not spread a selected-unit offer across other units of the same SKU', async () => {
    promotion('FULFILLMENT_UNIT');
    const priced = await pricePromotions(input);
    expect(priced.promotions[0]!.units).toEqual([
      { lineId: 'a', ordinal: 1, amountMinor: 51 },
      { lineId: 'a', ordinal: 3, amountMinor: 50 },
    ]);
    expect(f.scope.mock.calls[0]?.[1]?.lines[0]).toMatchObject({ categoryId: 'category-a', spuCode: 'SPU-A', skuCode: 'SKU-A' });
  });

  it('rejects quantities that exceed the provider-approved selected-SKU limit', async () => {
    promotion('FULFILLMENT_UNIT');
    f.scope.mockResolvedValueOnce({ eligibleLineIds: ['a'], eligibilityRevision: 'revision',
      selectedUnits: [{ lineId: 'a', ordinal: 1 }, { lineId: 'a', ordinal: 3 }], maxEligibleQuantityBySku: { 'variant-a': 1 } });
    await expect(pricePromotions(input)).rejects.toMatchObject({ code: 'QUOTE_CHANGED' });
  });

  it.each([
    ['duplicate ordinal', [{ lineId: 'a', ordinal: 1 }, { lineId: 'a', ordinal: 1 }]],
    ['ordinal beyond line quantity', [{ lineId: 'a', ordinal: 4 }]],
    ['unit on an ineligible line', [{ lineId: 'b', ordinal: 1 }]],
  ] as const)('rejects a provider selection with %s', async (_reason, selectedUnits) => {
    promotion('FULFILLMENT_UNIT');
    f.scope.mockResolvedValueOnce({ eligibleLineIds: ['a'], eligibilityRevision: 'revision', selectedUnits,
      maxEligibleQuantityBySku: { 'variant-a': 3, 'variant-b': 1 } });
    await expect(pricePromotions(input)).rejects.toMatchObject({ code: 'QUOTE_CHANGED' });
  });

  it('freezes tax-inclusive merchandise and item tax without taxing a fully discounted unit', async () => {
    promotion('FULFILLMENT_UNIT');
    f.scope.mockResolvedValueOnce({ eligibleLineIds: ['a'], eligibilityRevision: 'revision',
      selectedUnits: [{ lineId: 'a', ordinal: 2 }], maxEligibleQuantityBySku: { 'variant-a': 1 } });
    const priced = await pricePromotions(input);
    const discounts = [1, 2, 3].map(ordinal => BigInt(priced.promotions[0]?.units?.find(unit =>
      unit.lineId === 'a' && unit.ordinal === ordinal)?.amountMinor ?? 0));
    const units = originalUnits({ quantity: 3, grossMinor: 100, discounts, taxMinor: 33,
      taxInclusive: true, kind: 'PHYSICAL', funded: false });

    expect(units.map(({ ordinal, discountMinor, merchandiseNetMinor, itemTaxMinor }) =>
      [ordinal, discountMinor, merchandiseNetMinor, itemTaxMinor])).toEqual([
      [1, 0n, 83n, 17n], [2, 100n, 0n, 0n], [3, 0n, 84n, 16n],
    ]);
  });
});
