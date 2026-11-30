import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ locale: 'en' }));
vi.mock('@/hooks/use-localized-navigation', () => ({
  useLocalizedNavigation: () => ({ locale: state.locale, getHref: (route: string) => `/${state.locale}${route}` }),
}));

import BlackFridayPageClient from '@/app/[locale]/blackfriday/BlackFridayPageClient';
import { CARDS, priceCards } from '@/app/[locale]/blackfriday/cards';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// The page promises a sale; these were the promises of the previous campaign,
// which the store no longer runs.
const WITHDRAWN = ['raffle', 'gold pin', '抽奖', '抽獎', '純金', '纯金', 'No purchase necessary', '免购入', '免購入'];

const HEADLINES: Array<[string, string]> = [
  ['en', '15% off BOKMOO cards, and more off with a creator code'],
  ['zh-Hans', 'BOKMOO 实体卡 8.5 折，凭创作者折扣码还可再优惠'],
  ['zh-Hant', 'BOKMOO 實體卡 8.5 折，憑創作者折扣碼還可再優惠'],
  ['zh-HK', 'BOKMOO 實體卡 8.5 折，憑創作者折扣碼還可再優惠'],
  ['ja', 'BOKMOOカードが15%オフ、クリエイターコードでさらに割引'],
  ['ko', 'BOKMOO 카드 15% 할인, 크리에이터 코드로 추가 할인'],
  ['fr', '15 % de réduction sur les cartes BOKMOO, et davantage avec un code créateur'],
  ['de', '15 % Rabatt auf BOKMOO-Karten, mit Creator-Code noch mehr'],
];

// The store's Black Friday promotion as it runs (native_promotions): 15% off the two cards.
const SALE = { id: 'promo-bf-2026', discountType: 'percent', discountValue: 15, productIds: ['odoo-product-6', 'odoo-product-7'], activeNow: true };
const cards = (promotions: unknown[] | null) => priceCards(CARDS, promotions as never);

describe('Black Friday 2026 page', () => {
  it.each(HEADLINES)('speaks %s and makes no promise the store withdrew', (locale, headline) => {
    state.locale = locale;
    const { container } = render(<BlackFridayPageClient cards={cards([SALE])} />);
    const text = container.textContent ?? '';

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(headline);
    for (const withdrawn of WITHDRAWN) expect(text, `must not mention "${withdrawn}"`).not.toContain(withdrawn);
    // both cards, both prices, the automatic discount and the creator-code extra
    expect(text).toMatch(/(?:\$17|17\s*\$)/);
    expect(text).toMatch(/(?:\$34|34\s*\$)/);
    expect(text).toContain('support@bokmoo.com');
    // the catalog listing only shows eSIM plans, so this page is the way in to the cards
    expect(screen.getByRole('link', { name: /Black Friday deal|黑五价|黑五價|セールを見る|세일 보기|Black Friday|Angebot/ }).getAttribute('href')).toBe('#bf-cards');
    expect(screen.getByRole('link', { name: /BOKMOO Card/ }).getAttribute('href')).toBe(`/${locale}/products/odoo-product-6`);
    expect(screen.getByRole('link', { name: /Bluetooth Card/ }).getAttribute('href')).toBe(`/${locale}/products/odoo-product-7`);
  });

  it('shows each card at the price the promotion sells it at — the cards, not only the prose', () => {
    // The first version of this page carried its own copy of the sale prices. The sale went from 20% to 15%
    // off; the title and the fine print moved with it, the copy stayed at $16 and $32, and the test below only
    // asked the page's text for "$17" and "$34" somewhere — which the prose supplied. Now the prices come from
    // the promotion, and the cards are asked directly.
    state.locale = 'en';
    const { container } = render(<BlackFridayPageClient cards={cards([SALE])} />);
    const tiles = [...container.querySelectorAll<HTMLElement>('#bf-cards a')].map((tile) => tile.textContent ?? '');
    expect(tiles).toHaveLength(2);
    expect(tiles[0]).toContain('$17.00');
    expect(tiles[0]).toContain('$20.00');
    expect(tiles[1]).toContain('$34.00');
    expect(tiles[1]).toContain('$40.00');
    for (const stale of ['$16.00', '$32.00']) expect(container.textContent, `the page must not quote ${stale}`).not.toContain(stale);
  });

  it('follows the promotion wherever it is set, and shows list prices off a sale or when the promotions cannot be read', () => {
    const { container, rerender } = render(<BlackFridayPageClient cards={cards([{ ...SALE, discountValue: 20 }])} />);
    expect(container.querySelector('#bf-cards')?.textContent).toContain('$16.00');
    expect(container.querySelector('#bf-cards')?.textContent).toContain('$32.00');
    rerender(<BlackFridayPageClient cards={cards([{ ...SALE, activeNow: false }])} />);
    expect(container.querySelector('#bf-cards')?.textContent).toContain('$20.00');
    expect(container.querySelector('#bf-cards')?.textContent).not.toContain('$17.00');
    rerender(<BlackFridayPageClient cards={cards(null)} />);
    expect(container.querySelector('#bf-cards')?.textContent).not.toContain('$17.00');
    expect(container.querySelector('#bf-cards s')).toBeNull();
  });

  it('does not send the withdrawn promises through search engines either', () => {
    const source = readFileSync(path.resolve(__dirname, '../lib/seo/public-page-metadata.ts'), 'utf8');
    const block = source.slice(source.indexOf('blackfriday: {'), source.indexOf('home: {'));
    expect(block).toContain('15% off BOKMOO cards');
    for (const withdrawn of WITHDRAWN) expect(block, `metadata must not mention "${withdrawn}"`).not.toContain(withdrawn);
  });
});
