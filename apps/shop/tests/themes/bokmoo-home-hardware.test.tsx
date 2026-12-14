import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { HomePage } from '@shop-themes/bokmoo/src/components/HomePage';
import { Header } from '@shop-themes/bokmoo/src/components/Header';
import type { HeaderProps } from 'shared/src/types/theme';
import { HardwareSection } from '@shop-themes/bokmoo/src/components/HardwareSection';
import { getBokmooCatalog, type BokmooApiProduct } from '@shop-themes/bokmoo/src/lib/api';
import { HARDWARE_SECTION_ID, goToHardware } from '@shop-themes/bokmoo/src/lib/hardware';
import { resetSaleCachesForTests } from '@shop-themes/bokmoo/src/lib/sale';

// The home page offers its two cards where "Get BOKMOO" leads (2026-12, bokmoo 1.1.77). Before: the button left
// for the catalog page, and the only way to a card was to find it there. Each card is drawn on its podium
// (white for the plug-in card, black for the Bluetooth card: the two look alike from the front), with its
// price under the running promotion, and an order that adds it and goes straight to checkout.

vi.mock('@shop-themes/bokmoo/src/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shop-themes/bokmoo/src/lib/api')>();
  return { ...actual, getBokmooCatalog: vi.fn() };
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const themeRoot = path.resolve(__dirname, '../../../../packages/shop-themes/bokmoo');

type ApiProduct = BokmooApiProduct & { sourceUpdatedAt?: string };

const card = (id: string, name: string, price: number): ApiProduct => ({
  id,
  name,
  slug: id,
  productKind: 'goods',
  price,
  requiresShipping: true,
  isActive: true,
  sourceUpdatedAt: '2026-10-26T15:25:54.000Z',
  images: [`/media/${id}?v=1`],
  description: 'The card, in one paragraph.\n\nA second paragraph the home page leaves out.',
  variants: [{ id: `${id}-variant`, name, salePrice: price, isActive: true }],
  typeData: { provider: 'odoo' },
});
const BLUETOOTH = card('odoo-product-7', '[BOKMOO-BLE-V1] Bokmoo Bluetooth Card', 40);
const CARD_V1 = card('odoo-product-6', '[BOKMOO-CARD-V1] Bokmoo Card V1', 20);
const PLAN: ApiProduct = {
  id: 'boss-JP-1GB-7D', name: 'Japan 1GB/7 days', slug: 'jp-1gb-7d', productKind: 'digital', price: 4.9, isActive: true,
  variants: [{ id: 'boss-JP-1GB-7D-variant', name: 'Japan 1GB/7 days', salePrice: 4.9, isActive: true }],
  typeData: { esim: { country: 'Japan', region: 'Japan', carrier: 'KDDI' } },
};
/** The catalog answers the Bluetooth card first; the home page sets the plug-in card on the left. */
const CATALOG: ApiProduct[] = [BLUETOOTH, PLAN, CARD_V1];

const SALE = {
  id: 'promo-bf', slug: 'black-friday-2026', name: 'Black Friday 2026', status: 'active',
  startsAt: '2026-11-27T00:00:00.000Z', endsAt: '2099-12-01T00:00:00.000Z',
  discountType: 'percent', discountValue: 15, productIds: ['odoo-product-7'], perUserLimit: 0,
  banner: { title: 'Black Friday — 15% off the Bluetooth card', body: 'Nov 27 – Nov 30' }, rulesUrl: '/blackfriday', activeNow: true,
};

const catalog = vi.mocked(getBokmooCatalog);
let asked: string[] = [];

beforeEach(() => {
  cleanup();
  resetSaleCachesForTests();
  asked = [];
  window.localStorage.clear();
  window.location.hash = '';
  catalog.mockReset();
  catalog.mockResolvedValue({ items: CATALOG, page: 1, limit: 250, total: CATALOG.length } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    if (url.includes('/promotions/active')) return { ok: true, status: 200, json: async () => ({ success: true, data: { items: [SALE] } }) } as unknown as Response;
    return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
  }));
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, onchange: null, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn() })) as unknown as typeof window.matchMedia;
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const settle = async (ms = 60) => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); }); };
const cards = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('[data-purpose="hardware-card"]')];
const read = (file: string) => readFileSync(path.join(themeRoot, file), 'utf8');
const noop = () => undefined;
const headerProps: HeaderProps = {
  locale: 'en',
  isAuthenticated: false,
  cartItemCount: 0,
  onSearch: noop,
  onLogout: noop,
  onNavigateToCart: noop,
  onNavigateToProfile: noop,
  onNavigateToLogin: noop,
  onNavigateToRegister: noop,
  onNavigateToHome: noop,
  onNavigateToProducts: noop,
  onNavigateToCategories: noop,
  onNavigateToDeals: noop,
};

describe('the home page offers its two cards', () => {
  it('sets the plug-in card on the left and the Bluetooth card on the right, each drawn on its own podium', async () => {
    const { container } = render(<HomePage locale="en" onNavigate={vi.fn()} />);
    await settle();

    const section = container.querySelector<HTMLElement>(`#${HARDWARE_SECTION_ID}`);
    expect(section, 'the section the call-to-action leads to').toBeTruthy();
    expect(cards(container).map((card) => card.getAttribute('data-kind'))).toEqual(['plug-in', 'bluetooth']);
    expect(cards(container).map((card) => card.getAttribute('data-product-id'))).toEqual(['odoo-product-6', 'odoo-product-7']);
    expect(cards(container).map((card) => card.querySelector('h3')?.textContent)).toEqual(['Bokmoo Card', 'Bokmoo Smart eSIM Card']);
    const art = cards(container).map((card) => card.querySelector('svg[data-purpose="card-art"]'));
    expect(art.map((card) => card?.getAttribute('data-kind'))).toEqual(['plug-in', 'bluetooth']);
    // the two cards look alike from the front, so the podium tells them apart
    expect(art.map((card) => card?.getAttribute('data-tone'))).toEqual(['white', 'black']);
    // a drawing, not a picture, and decoration: the card's name is right below it
    expect(cards(container).every((card) => card.querySelector('img') === null)).toBe(true);
    expect(art.every((card) => card?.getAttribute('aria-hidden') === 'true')).toBe(true);
    // the plan in the catalog is not a card: it stays in the mall, while its starting price enriches the destination chip
    expect(container.textContent).not.toContain('Japan 1GB/7 days');
    const jpChip = container.querySelector('[data-purpose="popular-destinations"] a[href*="Japan"]');
    expect(jpChip?.textContent).toContain('from $4.90');
  });

  it('shows each price under the running promotion: the sale on the Bluetooth card, the list price on the other', async () => {
    const { container } = render(<HomePage locale="en" onNavigate={vi.fn()} />);
    await settle();
    await waitFor(() => expect(cards(container)[1].querySelector('[data-purpose="sale-price"]')).toBeTruthy());

    const [plugIn, bluetooth] = cards(container);
    expect(plugIn.querySelector('[data-purpose="price"]')?.textContent).toBe('$20.00');
    expect(plugIn.querySelector('[data-purpose="sale-price"]')).toBeNull();
    expect(bluetooth.querySelector('.bokmoo-sale-now')?.textContent).toBe('$34.00');
    expect(bluetooth.querySelector('.bokmoo-sale-was')?.textContent).toBe('$40.00');
    expect(bluetooth.querySelector('.bokmoo-sale-badge')?.textContent).toBe('-15%');
    // one question about promotions prices both cards
    expect(asked.filter((url) => url.includes('/promotions/active'))).toHaveLength(1);
  });

  it('sets the two cards side by side in a table, and points at the mall for the plans', async () => {
    const { container } = render(<HomePage locale="en" onNavigate={vi.fn()} />);
    await settle();

    const table = container.querySelector('[data-purpose="hardware-table"]');
    expect(table).toBeTruthy();
    const labelRows = [...table!.querySelectorAll('tbody tr.bokmoo-compare-label-row th')].map((cell) => cell.textContent);
    const valueRows = [...table!.querySelectorAll('tbody tr.bokmoo-compare-val-row')].map((row) => [...row.querySelectorAll('td')].map((cell) => cell.textContent));
    expect(labelRows.map((label, idx) => [label, ...valueRows[idx]])).toEqual([
      ['How it connects', 'Insert it into the SIM tray', 'Bluetooth to your phone'],
      ['eSIM profiles', 'Written to the card from the app', 'Several on one card, switched in the app'],
      ['Bluetooth pairing', 'Not needed', 'Needed once'],
      ['Standard eSIM QR', 'BOKMOO mall & any standard third-party eSIM', 'BOKMOO mall & any standard third-party eSIM'],
      ['Best for', 'A second number or a backup', 'Several lines on one card'],
    ]);
    const mall = container.querySelector('.bokmoo-hardware-mall a');
    expect(mall?.getAttribute('href')).toBe('https://esim.bokmoo.com');
    expect(mall?.getAttribute('target')).toBe('_blank');
    expect(mall?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('says nothing about the cards that their own descriptions do not say', async () => {
    // the design draft's cards carried a battery, a weight and profile counts nobody had confirmed
    const { container } = render(<HomePage locale="en" onNavigate={vi.fn()} />);
    await settle();
    const text = container.querySelector(`#${HARDWARE_SECTION_ID}`)?.textContent ?? '';
    for (const unconfirmed of ['72h', '28g', '15 eSIM', '10 eSIM', 'Type-C', '5G Ultra']) expect(text, unconfirmed).not.toContain(unconfirmed);
  });

  it('says it in the storefront’s language', async () => {
    const { container } = render(<HomePage locale="zh-Hans" onNavigate={vi.fn()} />);
    await settle();
    expect(screen.getByText('选择你的 BOKMOO 硬件')).toBeTruthy();
    const order = screen.getAllByRole('button', { name: /^立即下单/ });
    expect(order).toHaveLength(2);
    expect(order[1].getAttribute('aria-label')).toBe('立即下单: Bokmoo 智能 eSIM 卡');
    expect(container.querySelector('[data-purpose="hardware-table"] tbody th')?.textContent).toBe('怎么连接');
    expect(container.querySelector('.bokmoo-hardware-mall')?.textContent).toContain('去 eSIM 商城');
  });
});

describe('ordering a card from the home page', () => {
  it('adds the card and lets the store go on to checkout', async () => {
    const navigate = vi.fn();
    const add = vi.fn(async () => undefined);
    render(<HomePage locale="en" onAddToCart={add} onNavigate={navigate} />);
    await settle();

    fireEvent.click(screen.getByRole('button', { name: 'Order now: Bokmoo Smart eSIM Card' }));
    await settle();

    expect(add).toHaveBeenCalledWith('odoo-product-7');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('holds the button while the card is being added, and lets go when the store refuses', async () => {
    let refuse: (reason: Error) => void = () => undefined;
    const add = vi.fn(() => new Promise<void>((_, reject) => { refuse = reject; }));
    const { container } = render(<HomePage locale="en" onAddToCart={add} onNavigate={vi.fn()} />);
    await settle();

    const button = screen.getByRole('button', { name: 'Order now: Bokmoo Card' });
    fireEvent.click(button);
    await settle(20);
    expect(button).toBeDisabled();
    expect(button.textContent).toContain('Adding…');

    await act(async () => { refuse(new Error('out of stock')); });
    expect(button).toBeEnabled();
    expect(button.textContent).toContain('Order now');
    expect(container.querySelector(`#${HARDWARE_SECTION_ID}`)).toBeTruthy();
  });

  it('opens the card’s page on a store that does not hand over the cart', async () => {
    const navigate = vi.fn();
    render(<HomePage locale="en" onNavigate={navigate} />);
    await settle();

    fireEvent.click(screen.getByRole('button', { name: 'Order now: Bokmoo Card' }));
    expect(navigate).toHaveBeenCalledWith('/products/odoo-product-6');
  });

  it('opens the card’s page for its details', async () => {
    const navigate = vi.fn();
    render(<HardwareSection locale="en" onAddToCart={vi.fn()} onNavigate={navigate} />);
    await settle();

    const detailLink = screen.getAllByRole('link', { name: /Details/ })[0];
    expect(detailLink.getAttribute('href')).toBe('/en/products/odoo-product-6');
    fireEvent.click(detailLink);
    expect(navigate).toHaveBeenCalledWith('/products/odoo-product-6');
  });
});

describe('when the catalog cannot be read', () => {
  it('says so and points at the catalog page, and draws no table', async () => {
    catalog.mockRejectedValue(new Error('offline'));
    const navigate = vi.fn();
    const { container } = render(<HomePage locale="en" onNavigate={navigate} />);
    await settle();

    expect(screen.getByText(/The cards are unavailable right now/)).toBeTruthy();
    expect(cards(container)).toHaveLength(0);
    expect(container.querySelector('[data-purpose="hardware-table"]')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: '→' }));
    expect(navigate).toHaveBeenCalledWith('/products');
  });

  it('keeps two places while the catalog is on its way, so the page does not jump', () => {
    const { container } = render(<HomePage locale="en" onNavigate={vi.fn()} />);
    expect(cards(container).map((card) => card.getAttribute('data-state'))).toEqual(['loading', 'loading']);
  });
});

describe('"Choose a Card" / "Get BOKMOO" leads to the cards', () => {
  it('scrolls to them on the home page', async () => {
    const navigate = vi.fn();
    const { container } = render(<HomePage locale="en" onNavigate={navigate} />);
    await settle();

    fireEvent.click(screen.getByRole('button', { name: /Choose a Card/ }));
    const section = container.querySelector(`#${HARDWARE_SECTION_ID}`);
    expect(section?.scrollIntoView).toHaveBeenCalledTimes(1);
    expect((section!.scrollIntoView as unknown as { mock: { calls: unknown[][] } }).mock.calls[0][0]).toMatchObject({ block: 'start' });
    expect(navigate).not.toHaveBeenCalled();
  });

  it('asks for the home page with the hash where the cards are not on the page', () => {
    const navigate = vi.fn();
    const { container } = render(<Header {...headerProps} onNavigate={navigate} />);

    fireEvent.click(screen.getByRole('link', { name: /Get BOKMOO/ }));
    expect(navigate).toHaveBeenCalledWith('/#hardware');
    expect(container.querySelector(`#${HARDWARE_SECTION_ID}`)).toBeNull();
  });

  it('scrolls when they are on the page, wherever the call comes from', () => {
    const navigate = vi.fn();
    render(<div id={HARDWARE_SECTION_ID}>cards</div>);
    expect(goToHardware(navigate)).toBe(true);
    expect(document.getElementById(HARDWARE_SECTION_ID)!.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it('honours #hardware on arrival once the cards have rendered', async () => {
    window.location.hash = '#hardware';
    const { container } = render(<HomePage locale="en" onNavigate={vi.fn()} />);
    // the section is there before the catalog answers, and the scroll waits for neither: it comes on the first look
    await waitFor(() => expect(container.querySelector(`#${HARDWARE_SECTION_ID}`)?.scrollIntoView).toHaveBeenCalledTimes(1));
    await settle();
    expect(cards(container)[0]?.getAttribute('data-kind')).toBe('plug-in');
    expect(container.querySelector(`#${HARDWARE_SECTION_ID}`)?.scrollIntoView).toHaveBeenCalledTimes(1);
  });
});

describe('the section’s stylesheet', () => {
  const start = '/* >>> Home hardware';
  const end = '/* <<< Home hardware end */\n';
  const block = (file: string) => {
    const source = read(file);
    const at = source.indexOf(start);
    return source.slice(at, source.indexOf(end, at) + end.length);
  };

  it('is the same block in both stylesheets', () => {
    expect(block('src/tokens.css')).toBe(block('theme-pack/tokens.css'));
  });

  it('styles every class the section uses, and no rule twice', () => {
    const css = block('src/tokens.css');
    const component = read('src/components/HardwareSection.tsx');
    const classes = new Set([...component.matchAll(/\bbokmoo-hardware[a-z-]*\b/g)].map((match) => match[0]));
    expect(classes.size).toBeGreaterThan(15);
    for (const className of classes) expect(css, className).toContain(`.${className}`);
    const selectors = [...css.matchAll(/^(\.[^{]*?) \{\s*$/gm)].map((match) => match[1]);
    expect(selectors.length).toBeGreaterThan(30);
    expect(new Set(selectors).size, 'no rule is declared twice').toBe(selectors.length);
  });

  it('leaves room under the sticky header when it is scrolled to', () => {
    expect(block('theme-pack/tokens.css')).toContain('scroll-margin-top: 5rem');
  });
});
