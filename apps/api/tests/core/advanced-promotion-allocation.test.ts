import { beforeEach, describe, expect, it, vi } from 'vitest';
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
});
