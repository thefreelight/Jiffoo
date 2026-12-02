import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ locale: 'en' }));
vi.mock('@/hooks/use-localized-navigation', () => ({
  useLocalizedNavigation: () => ({ locale: state.locale, getHref: (route: string) => `/${state.locale}${route}` }),
}));
vi.mock('@/lib/server-api-url', () => ({ resolveServerApiOrigin: async () => 'https://api.example.test/' }));

import BlackFridayPageClient from '@/app/[locale]/blackfriday/BlackFridayPageClient';
import { campaignPage } from '@/app/[locale]/blackfriday/cards';
import { resetActivePromotionsForTests } from '@/lib/active-promotions';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// The page used to carry its own copy of the sale — "Black Friday 2026", "15% off", "$17" — and every
// campaign after it inherited the words. Now the page says what the promotion says.

// The store's sales as the core answers GET /api/v1/promotions/active: the banner comes in the language asked for.
const SALE_ROW = {
  id: '92e80fb9-3568-432d-832c-5e924247aa01', slug: 'double-12-2026', name: 'Double 12 2026', status: 'active',
  startsAt: '2026-12-02T00:00:00.000Z', endsAt: '2026-12-15T00:00:00.000Z',
  discountType: 'percent', discountValue: 10, productIds: ['odoo-product-6', 'odoo-product-7'], perUserLimit: 0,
  rulesUrl: 'https://bokmoo.com/blackfriday', activeNow: true,
};
const BANNER = {
  'zh-Hans': { title: '双 12 年末礼遇 · BOKMOO 实体卡', body: '12 月 2 日至 14 日：BOKMOO 卡与智能 eSIM 卡 9 折，结算时自动生效。', badge: '🔥 双 12 年末礼遇', cta: '立即享受 9 折' },
  'zh-Hant': { title: '雙 12 年末禮遇 · BOKMOO 實體卡', body: '12 月 2 日至 14 日：BOKMOO 卡與智慧 eSIM 卡 9 折，結帳時自動生效。', badge: '🔥 雙 12 年末禮遇', cta: '立即享受 9 折' },
  en: { title: 'Double 12: BOKMOO cards 10% off', body: 'Dec 2–14: 10% off the BOKMOO cards, applied automatically at checkout.', badge: '🔥 Double 12', cta: 'Shop the Double 12 deal' },
};
const BLACK_FRIDAY_ROW = {
  ...SALE_ROW, id: 'promo-bf-2026', slug: 'black-friday-2026', name: 'Black Friday 2026',
  startsAt: '2026-11-27T00:00:00.000Z', endsAt: '2026-12-01T00:00:00.000Z', discountValue: 15,
};
// the Black Friday sale had its own banner; a sale's words are its own
const BLACK_FRIDAY_BANNER = {
  'zh-Hans': { title: '黑五 2026 · BOKMOO 实体卡', body: '11 月 27 日至 30 日：两张实体卡 8.5 折。', badge: '🔥 黑五 2026', cta: '去抢黑五价' },
  'zh-Hant': { title: '黑五 2026 · BOKMOO 實體卡', body: '11 月 27 日至 30 日：兩張實體卡 8.5 折。', badge: '🔥 黑五 2026', cta: '去搶黑五價' },
  en: { title: 'Black Friday 2026: BOKMOO cards 15% off', body: 'Nov 27–30: 15% off the BOKMOO cards.', badge: '🔥 Black Friday', cta: 'Shop the Black Friday deal' },
};

/** What the core answers for a language; it answers the banner in that language or not at all, as the real one does. */
function coreAnswers(rows: unknown[], banners: Record<string, Record<string, string>>) {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const locale = new URL(String(input)).searchParams.get('locale') ?? 'en';
    // as the real core: a banner in the language asked for, else English
    const items = rows.map((row) => ({ ...(row as object), banner: banners[locale] ?? banners.en }));
    return { ok: true, status: 200, json: async () => ({ success: true, data: { items } }) } as unknown as Response;
  }));
}

/** The page for a storefront locale, through the function the server page calls. */
async function renderPage(locale: string) {
  state.locale = locale;
  const { cards, words } = await campaignPage(locale);
  return render(<BlackFridayPageClient cards={cards} words={words} />);
}

describe('a campaign rules page', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetActivePromotionsForTests(); });

  it.each([
    ['en', 'Double 12: BOKMOO cards 10% off', 'Shop the Double 12 deal'],
    ['zh-Hans', '双 12 年末礼遇 · BOKMOO 实体卡', '立即享受 9 折'],
    ['zh-Hant', '雙 12 年末禮遇 · BOKMOO 實體卡', '立即享受 9 折'],
    ['zh-HK', '雙 12 年末禮遇 · BOKMOO 實體卡', '立即享受 9 折'],
  ] as const)('is titled and called to action with the banner of the sale, read in %s', async (locale, title, cta) => {
    coreAnswers([SALE_ROW], BANNER);
    await renderPage(locale);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(title);
    expect(screen.getByRole('link', { name: new RegExp(cta) }).getAttribute('href')).toBe('#bf-cards');
    // asked in the tag the core knows: "hans" would have answered an English banner
    expect(fetch).toHaveBeenCalledWith('https://api.example.test/api/v1/promotions/active?locale=' + (locale.startsWith('zh-HK') || locale === 'zh-Hant' ? 'zh-Hant' : locale), expect.anything());
  });

  it('says when the sale runs and what it takes off, in Chinese the Chinese way', async () => {
    coreAnswers([SALE_ROW], BANNER);
    const { container } = await renderPage('zh-Hans');
    const text = container.textContent ?? '';
    expect(text).toContain('2026 年 12 月 2 日 00:00 — 2026 年 12 月 14 日 23:59（UTC）');
    expect(text).toContain('参与活动的商品 9 折');
    expect(text, '10% off is 9 折, not "10%"').not.toContain('10%');
  });

  it('says it in English too', async () => {
    coreAnswers([SALE_ROW], BANNER);
    const { container } = await renderPage('en');
    const text = container.textContent ?? '';
    expect(text).toContain('Dec 2, 2026 00:00 — Dec 14, 2026 23:59 (UTC)');
    expect(text).toContain('10% off on the participating products');
  });

  it('counts the Chinese discount the Chinese way: 10% off is 9 折, 15% off is 8.5 折', async () => {
    coreAnswers([SALE_ROW], BANNER);
    const first = await renderPage('zh-Hans');
    expect(first.container.textContent).toContain('9 折');
    expect(first.container.textContent).not.toContain('8.5 折');
    first.unmount();
    resetActivePromotionsForTests();
    coreAnswers([BLACK_FRIDAY_ROW], BLACK_FRIDAY_BANNER);
    const second = await renderPage('zh-Hans');
    expect(second.container.textContent).toContain('8.5 折');
    expect(second.container.textContent).not.toContain('9 折');
  });

  it('follows the sale wherever it is set, and prices the cards the way the checkout does', async () => {
    coreAnswers([SALE_ROW], BANNER);
    const sale = await renderPage('en');
    const tiles = [...sale.container.querySelectorAll<HTMLElement>('#bf-cards a')].map((tile) => tile.textContent ?? '');
    expect(tiles[0]).toContain('$18.00');
    expect(tiles[0]).toContain('$20.00');
    expect(tiles[1]).toContain('$36.00');
    sale.unmount();
    resetActivePromotionsForTests();
    coreAnswers([BLACK_FRIDAY_ROW], BLACK_FRIDAY_BANNER);
    const earlier = await renderPage('en');
    expect(earlier.container.querySelector('#bf-cards')?.textContent).toContain('$17.00');
    expect(earlier.container.querySelector('#bf-cards')?.textContent).not.toContain('$18.00');
  });

  it('carries no words of a sale that is over', async () => {
    coreAnswers([SALE_ROW], BANNER);
    for (const locale of ['en', 'zh-Hans', 'zh-Hant']) {
      const { container, unmount } = await renderPage(locale);
      const text = container.textContent ?? '';
      for (const stale of ['Black Friday', '黑五', '15% off', '8.5 折', '$17', '$34']) expect(text, `${locale} must not say "${stale}"`).not.toContain(stale);
      unmount();
    }
  });

  it('keeps the part every sale has in common', async () => {
    coreAnswers([SALE_ROW], BANNER);
    const { container } = await renderPage('en');
    const text = container.textContent ?? '';
    expect(text).toContain('support@bokmoo.com');
    expect(text).toContain('applied automatically at checkout');
    // the catalog listing only shows eSIM plans, so this page is the way in to the cards
    expect(screen.getByRole('link', { name: /BOKMOO Card/ }).getAttribute('href')).toBe('/en/products/odoo-product-6');
    expect(screen.getByRole('link', { name: /Bluetooth Card/ }).getAttribute('href')).toBe('/en/products/odoo-product-7');
  });

  it('still says a sale is on when its banner has no words for this language', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { items: [{ ...SALE_ROW, banner: {} }] } }) } as unknown as Response)));
    await renderPage('en');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Current sale');
    expect(screen.getByRole('link', { name: /Shop the sale/ }).getAttribute('href')).toBe('#bf-cards');
    expect(screen.getByRole('heading', { level: 1 }).textContent).not.toBe('');
  });

  it('has nothing to say about a sale when none is running: no window, no deal, cards at list price', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { items: [] } }) } as unknown as Response)));
    const { container } = await renderPage('en');
    // the fine print says "(UTC)" whatever happens; the window box and the deal are what must be empty
    expect(container.querySelector('.text-lg.font-bold')?.textContent, 'the window').toBe('');
    expect(container.textContent).not.toContain('% off');
    expect(container.querySelector('#bf-cards s')).toBeNull();
    expect(container.querySelector('#bf-cards')?.textContent).toContain('$20.00');
  });

  it('says nothing about a sale when the promotions cannot be read, rather than a sale it cannot vouch for', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNRESET'); }));
    const { container } = await renderPage('en');
    expect(container.querySelector('.text-lg.font-bold')?.textContent, 'the window').toBe('');
    expect(container.querySelector('#bf-cards s')).toBeNull();
  });

  it('does not send a stale sale through search engines either', () => {
    const source = readFileSync(path.resolve(__dirname, '../lib/seo/public-page-metadata.ts'), 'utf8');
    const block = source.slice(source.indexOf('blackfriday: {'), source.indexOf('home: {'));
    for (const stale of ['Black Friday', '黑五', '15% off', '8.5 折', '2026']) expect(block, `metadata must not say "${stale}"`).not.toContain(stale);
    expect(block).toContain('Campaign');
  });
});
