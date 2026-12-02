import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/server-api-url', () => ({ resolveServerApiOrigin: async () => 'https://api.example.test/' }));

import { getActivePromotions, promotionFor, resetActivePromotionsForTests, saleUnitPrice, type ActivePromotion } from '@/lib/active-promotions';
import { CARDS, priceCards } from '@/app/[locale]/blackfriday/cards';

// The store's automatic promotions as the core reports them (GET /api/v1/promotions/active), and the prices a
// page shows for them. 2026-11-30: the Black Friday page carried its own copy of the sale prices, and when the
// sale went from 20% to 15% off the copy stayed at the old numbers.

const LIVE = {
  success: true,
  data: {
    items: [
      {
        id: 'promo-bf-2026', slug: 'black-friday-2026', name: 'Black Friday 2026', status: 'active',
        startsAt: '2026-11-27T00:00:00.000Z', endsAt: '2026-12-01T00:00:00.000Z',
        discountType: 'percent', discountValue: 15, productIds: ['odoo-product-6', 'odoo-product-7'], perUserLimit: 0,
        banner: { title: 'Black Friday — 15% off', body: 'Nov 27 – Nov 30' }, rulesUrl: '/blackfriday', activeNow: true,
      },
      { id: 'broken', discountType: 'percent', discountValue: 0, productIds: [], activeNow: true },
      { id: 'no-value', discountType: 'percent', productIds: ['x'], activeNow: true },
    ],
  },
};

const respond = (body: unknown, status = 200) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: status < 400, status, json: async () => body }) as unknown as Response));

describe('the promotion a card is under', () => {
  const percent = (value: number, productIds: string[] | null = null, activeNow = true): ActivePromotion => ({ id: `p${value}`, discountType: 'percent', discountValue: value, productIds, activeNow });

  it('is the first active promotion that covers it; one that names no products covers every product', () => {
    const sales = [percent(10, ['other']), percent(15), percent(20, ['odoo-product-6'])];
    expect(promotionFor(sales, 'odoo-product-6')?.discountValue).toBe(15);
    expect(promotionFor(sales, 'anything-else')?.discountValue).toBe(15);
    expect(promotionFor([percent(10, [])], 'odoo-product-6'), 'a promotion naming no products covers nothing here').toBeNull();
    expect(promotionFor([percent(10, null, false)], 'odoo-product-6'), 'not one that is not running').toBeNull();
    expect(promotionFor(null, 'odoo-product-6')).toBeNull();
  });

  it('takes the price down the way the checkout does, to the cent and never below one cent', () => {
    expect(saleUnitPrice(percent(15), 20)).toBe(17);
    expect(saleUnitPrice(percent(15), 40)).toBe(34);
    expect(saleUnitPrice(percent(20), 20), 'the sale as it ran the first two days').toBe(16);
    expect(saleUnitPrice(percent(15), 19.99)).toBe(16.99);
    expect(saleUnitPrice({ id: 'f', discountType: 'fixed', discountValue: 5, productIds: null, activeNow: true }, 20)).toBe(15);
    expect(saleUnitPrice({ id: 'f', discountType: 'fixed', discountValue: 50, productIds: null, activeNow: true }, 20)).toBe(0.01);
  });

  it('prices the Black Friday cards from the promotion, and leaves them at list price off a sale', () => {
    expect(priceCards(CARDS, [percent(15, ['odoo-product-6', 'odoo-product-7'])]).map((card) => [card.id, card.listPrice, card.salePrice])).toEqual([
      ['odoo-product-6', 20, 17],
      ['odoo-product-7', 40, 34],
    ]);
    expect(priceCards(CARDS, null).every((card) => card.salePrice === null)).toBe(true);
  });
});

describe('reading the promotions the store runs', () => {
  beforeEach(() => { resetActivePromotionsForTests(); respond(LIVE); });
  afterEach(() => { vi.unstubAllGlobals(); resetActivePromotionsForTests(); });

  it('asks the core for the active promotions and keeps the ones that carry a discount', async () => {
    const promotions = await getActivePromotions();
    expect(fetch).toHaveBeenCalledWith('https://api.example.test/api/v1/promotions/active?locale=en', expect.objectContaining({ cache: 'no-store' }));
    expect(promotions).toEqual([
      {
        id: 'promo-bf-2026', discountType: 'percent', discountValue: 15, productIds: ['odoo-product-6', 'odoo-product-7'], activeNow: true,
        startsAt: '2026-11-27T00:00:00.000Z', endsAt: '2026-12-01T00:00:00.000Z', banner: { title: 'Black Friday — 15% off', body: 'Nov 27 – Nov 30' },
      },
    ]);
  });

  it('asks in the page’s language, so the banner comes in that language, and caches each language apart', async () => {
    await getActivePromotions({ locale: 'zh-Hans' });
    expect(fetch).toHaveBeenLastCalledWith('https://api.example.test/api/v1/promotions/active?locale=zh-Hans', expect.objectContaining({ cache: 'no-store' }));
    await getActivePromotions({ locale: 'zh-Hans' });
    expect(fetch, 'the same language is read once').toHaveBeenCalledTimes(1);
    await getActivePromotions({ locale: 'ja' });
    expect(fetch, 'another language is read again').toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith('https://api.example.test/api/v1/promotions/active?locale=ja', expect.anything());
  });

  it('keeps only the words of a banner, and nothing when the core sent none', async () => {
    respond({ success: true, data: { items: [
      { id: 'words', discountType: 'percent', discountValue: 10, startsAt: 12, banner: { title: 'Sale', body: '', cta: 5, extra: 'x' } },
      { id: 'no-banner', discountType: 'percent', discountValue: 10 },
    ] } });
    resetActivePromotionsForTests();
    const promotions = await getActivePromotions() ?? [];
    expect(promotions[0].banner).toEqual({ title: 'Sale', body: '' });
    expect(promotions[0].startsAt, 'a window that is not a string is left out').toBeUndefined();
    expect(promotions[1].banner).toBeUndefined();
  });

  it('is null when they cannot be read, so a page shows list prices rather than a sale price it cannot vouch for', async () => {
    respond({ success: false }, 503);
    expect(await getActivePromotions()).toBeNull();
    resetActivePromotionsForTests();
    respond({ success: true, data: { items: 'not a list' } });
    expect(await getActivePromotions()).toEqual([]);
    resetActivePromotionsForTests();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNRESET'); }));
    expect(await getActivePromotions()).toBeNull();
  });
});
