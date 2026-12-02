import { describe, expect, it } from 'vitest';

import { campaignDeal, campaignDiscount, campaignWindow } from '@/app/[locale]/blackfriday/campaign';

// The two sales the store has run, as the core reports them.
const BLACK_FRIDAY = { startsAt: '2026-11-27T00:00:00.000Z', endsAt: '2026-12-01T00:00:00.000Z', discountType: 'percent' as const, discountValue: 15 };
const DOUBLE_TWELVE = { startsAt: '2026-12-02T00:00:00.000Z', endsAt: '2026-12-15T00:00:00.000Z', discountType: 'percent' as const, discountValue: 10 };
const LANGS = ['en', 'hans', 'hant', 'ja', 'ko', 'fr', 'de'] as const;

describe('the discount a campaign page names', () => {
  it('counts the way each language counts: Chinese says what is paid, the rest say what is taken off', () => {
    expect(campaignDiscount(BLACK_FRIDAY, 'en')).toBe('15% off');
    expect(campaignDiscount(BLACK_FRIDAY, 'hans')).toBe('8.5 折');
    expect(campaignDiscount(BLACK_FRIDAY, 'hant')).toBe('8.5 折');
    expect(campaignDiscount(DOUBLE_TWELVE, 'hans')).toBe('9 折');
    expect(campaignDiscount(DOUBLE_TWELVE, 'hant')).toBe('9 折');
    expect(campaignDiscount(DOUBLE_TWELVE, 'en')).toBe('10% off');
    expect(campaignDiscount(DOUBLE_TWELVE, 'ja')).toBe('10%オフ');
    expect(campaignDiscount(DOUBLE_TWELVE, 'ko')).toBe('10% 할인');
    expect(campaignDiscount(DOUBLE_TWELVE, 'fr')).toBe('10 %');
    expect(campaignDiscount(DOUBLE_TWELVE, 'de')).toBe('10 %');
  });

  it('writes a fixed amount as the amount, never as a percent', () => {
    const fixed = { ...DOUBLE_TWELVE, discountType: 'fixed' as const, discountValue: 5 };
    for (const lang of LANGS) {
      expect(campaignDiscount(fixed, lang)).toBe('$5');
      expect(campaignDiscount(fixed, lang)).not.toContain('%');
      expect(campaignDiscount(fixed, lang)).not.toContain('折');
    }
  });
});

describe('when the campaign page says the sale runs', () => {
  it('ends on the last day a sale price can be had, not on the midnight after it', () => {
    expect(campaignWindow(DOUBLE_TWELVE, 'en')).toBe('Dec 2, 2026 00:00 — Dec 14, 2026 23:59 (UTC)');
    expect(campaignWindow(BLACK_FRIDAY, 'en')).toBe('Nov 27, 2026 00:00 — Nov 30, 2026 23:59 (UTC)');
  });

  it('writes the days without a leading zero, the way the page always did', () => {
    expect(campaignWindow(DOUBLE_TWELVE, 'hans')).toBe('2026 年 12 月 2 日 00:00 — 2026 年 12 月 14 日 23:59（UTC）');
    expect(campaignWindow(DOUBLE_TWELVE, 'hant')).toBe('2026 年 12 月 2 日 00:00 — 2026 年 12 月 14 日 23:59（UTC）');
    expect(campaignWindow(DOUBLE_TWELVE, 'ja')).toBe('2026年12月2日 00:00 — 12月14日 23:59（UTC）');
    expect(campaignWindow(DOUBLE_TWELVE, 'ko')).toBe('2026년 12월 2일 00:00 — 12월 14일 23:59 (UTC)');
    expect(campaignWindow(DOUBLE_TWELVE, 'fr')).toBe('2 décembre 2026 00:00 — 14 décembre 2026 23:59 (UTC)');
    expect(campaignWindow(DOUBLE_TWELVE, 'de')).toBe('2. Dezember 2026 00:00 — 14. Dezember 2026 23:59 (UTC)');
  });

  it('is empty when the promotion does not say, rather than a date made up', () => {
    expect(campaignWindow({ ...DOUBLE_TWELVE, startsAt: undefined }, 'en')).toBe('');
    expect(campaignWindow({ ...DOUBLE_TWELVE, endsAt: 'not a date' }, 'en')).toBe('');
  });
});

describe('the deal a campaign page states', () => {
  it('puts the window and the discount together', () => {
    expect(campaignDeal(DOUBLE_TWELVE, 'en')).toBe('Dec 2, 2026 00:00 — Dec 14, 2026 23:59 (UTC): 10% off on the participating products; each product\'s price is on its card below.');
    expect(campaignDeal(DOUBLE_TWELVE, 'hans')).toBe('2026 年 12 月 2 日 00:00 — 2026 年 12 月 14 日 23:59（UTC），参与活动的商品 9 折，各商品价格见下方卡片。');
    expect(campaignDeal(DOUBLE_TWELVE, 'hant')).toBe('2026 年 12 月 2 日 00:00 — 2026 年 12 月 14 日 23:59（UTC），參與活動的商品 9 折，各商品價格見下方卡片。');
  });

  it('is empty when the promotion does not say when it runs', () => {
    expect(campaignDeal({ ...DOUBLE_TWELVE, startsAt: undefined }, 'en')).toBe('');
  });

  it('names no price, so it can never disagree with the cards below it', () => {
    for (const lang of LANGS) {
      expect(campaignDeal(DOUBLE_TWELVE, lang)).not.toMatch(/\$\d/);
    }
  });
});
