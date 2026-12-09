import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FooterProps, HeaderProps } from 'shared/src/types/theme';
import { Footer as BokmooFooter } from '@shop-themes/bokmoo/src/components/Footer';
import { Footer as EsimFooter } from '@shop-themes/esim/src/components/Footer';
import { Header as EsimHeader } from '@shop-themes/esim/src/components/Header';
import { RoutePlanner } from '@shop-themes/esim/src/components/route/RoutePlanner';
import { getEsimProducts, type EsimApiProduct } from '@shop-themes/esim/src/lib/api';

// Two things a phone could not do on these storefronts. The eSIM mall's header leaned on
// `hidden md:flex` / `md:hidden` around a logo that never shrank, so the row was 707px wide
// on a 390px phone: sign-in, cart and the menu button sat off-screen to the right, and the
// whole page became scrollable sideways. And both themes pin a bottom navigation over the
// page without leaving room for it, so the footer's last lines stayed under the bar.

vi.mock('@shop-themes/esim/src/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@shop-themes/esim/src/lib/api')>();
  return { ...actual, getEsimProducts: vi.fn() };
});

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const themesRoot = path.resolve(__dirname, '../../../../packages/shop-themes');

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
const footerProps: FooterProps = {
  locale: 'en',
  onNavigateToProducts: noop,
  onNavigateToCategories: noop,
  onNavigateToDeals: noop,
  onNavigateToNewArrivals: noop,
  onNavigateToBestsellers: noop,
  onNavigateToHelp: noop,
  onNavigateToContact: noop,
  onNavigateToPrivacy: noop,
  onNavigateToTerms: noop,
};

// The footer mounts the support chat widget, which loads its config on mount.
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => '' })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const themeFile = (theme: string, file: string) => readFileSync(path.join(themesRoot, theme, file), 'utf8');

const CHROME_BLOCK = /\/\* >>> Responsive chrome[\s\S]*?\/\* <<< Responsive chrome end \*\//;

const DISPLAY_UTILITY = /^(?:hidden|flex|inline-flex|block|inline|inline-block|grid)$|^(?:sm|md|lg|xl|2xl):(?:hidden|flex|inline-flex|block|inline)$/;

// What the eSIM theme's stylesheet controls per element, and the utilities that would race it
// in the cascade.
const ESIM_STYLESHEET_OWNED: Array<[string, RegExp]> = [
  ['esim-header-bar', /^gap-|^[px][xl]-/],
  ['esim-header-actions', /^gap-|^ml-/],
  ['esim-header-logo', /^(?:\w+:)?h-/],
  ['esim-header-nav', /^gap-|^hidden$|^(?:sm|md|lg|xl|2xl):/],
  ['esim-header-signin', DISPLAY_UTILITY],
  ['esim-header-cta', DISPLAY_UTILITY],
  ['esim-header-burger', new RegExp(`${DISPLAY_UTILITY.source}|^ml-|^w-/`)],
  ['esim-header-signin-label', DISPLAY_UTILITY],
  ['esim-header-locale-label', DISPLAY_UTILITY],
  ['esim-header-locale-chevron', DISPLAY_UTILITY],
  ['esim-header-account-chevron', DISPLAY_UTILITY],
];

function classTokens(markup: string): string[][] {
  return [...markup.matchAll(/class="([^"]*)"/g)].map((match) => (match[1] ?? '').split(/\s+/).filter(Boolean));
}

describe('eSIM mall responsive header', () => {
  it.each([
    ['signed out', { isAuthenticated: false }],
    ['signed in', { isAuthenticated: true, user: { id: 'u1', email: 'ada@example.com', firstName: 'Ada' } }],
  ])('lets the theme stylesheet own the header layout (%s)', (_name, overrides) => {
    const { container } = render(<EsimHeader {...headerProps} {...overrides} />);
    const tokens = classTokens(container.innerHTML);

    for (const name of ['esim-header-bar', 'esim-header-actions', 'esim-header-logo', 'esim-header-nav', 'esim-header-signin', 'esim-header-cta', 'esim-header-burger']) {
      expect(tokens.some((list) => list.includes(name)), `${name} is rendered`).toBe(true);
    }
    for (const [name, forbidden] of ESIM_STYLESHEET_OWNED) {
      for (const list of tokens.filter((item) => item.includes(name))) {
        expect(list.filter((token) => forbidden.test(token)), `${name} must not carry`).toEqual([]);
      }
    }
  });

  it('gives the open menu panel its own class instead of a breakpoint utility', () => {
    render(<EsimHeader {...headerProps} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));

    const panel = document.getElementById('esim-mobile-menu');
    expect(panel?.classList.contains('esim-header-menu')).toBe(true);
    expect([...(panel?.classList ?? [])].filter((token) => DISPLAY_UTILITY.test(token))).toEqual([]);
  });

  it('keeps the phone row to the logo, the language button, the cart and the menu button', () => {
    render(<EsimHeader {...headerProps} />);
    const bar = document.querySelector('.esim-header-bar');
    expect(bar).toBeTruthy();

    // The row's direct children, in order: nothing else may sit in it (the logo link is the
    // `group` its hover styles key on).
    const children = [...(bar?.children ?? [])].map((child) => [...child.classList].find((name) => name === 'group' || name.startsWith('esim-header-')));
    expect(children).toEqual(['group', 'esim-header-nav', 'esim-header-actions', 'esim-header-burger']);

    const actions = document.querySelector('.esim-header-actions');
    const owned = [...(actions?.querySelectorAll('[class*="esim-header-"]') ?? [])].map((node) => [...node.classList].find((name) => name.startsWith('esim-header-')));
    expect(owned).toEqual(['esim-header-locale-label', 'esim-header-locale-chevron', 'esim-header-signin', 'esim-header-signin-label', 'esim-header-cta']);
  });

  it('ships the same responsive chrome block in both stylesheets, covering every class the components use', () => {
    const blocks = ['src/tokens.css', 'theme-pack/tokens.css'].map((file) => CHROME_BLOCK.exec(themeFile('esim', file))?.[0]);
    expect(blocks[0], 'src/tokens.css carries the block').toBeTruthy();
    expect(blocks[1], 'theme-pack/tokens.css carries the same block').toBe(blocks[0]);

    const used = new Set([
      ...(themeFile('esim', 'src/components/Header.tsx').match(/esim-header-[a-z-]+/g) ?? []),
      ...(themeFile('esim', 'src/components/Footer.tsx').match(/esim-footer-[a-z-]+/g) ?? []),
    ]);
    expect(used.size).toBeGreaterThan(8);
    for (const name of used) {
      expect(blocks[0], `${name} is styled`).toMatch(new RegExp(`\\.${name}[\\s.{,]`));
    }
  });

  it('declares each selector once per breakpoint', () => {
    const seen = new Set<string>();
    const duplicates: string[] = [];
    for (const rule of parseChromeRules(themeFile('esim', 'theme-pack/tokens.css'))) {
      for (const selector of rule.selectors) {
        const key = `${rule.media} => ${selector}`;
        if (seen.has(key)) duplicates.push(key);
        seen.add(key);
      }
    }
    expect(duplicates).toEqual([]);
  });

  it.each([
    // [class, width, expected display]
    ['esim-header-burger', 390, 'flex'],
    ['esim-header-burger', 1279, 'flex'],
    ['esim-header-burger', 1280, 'none'],
    ['esim-header-nav', 1279, 'none'],
    ['esim-header-nav', 1280, 'flex'],
    ['esim-header-cta', 1279, 'none'],
    ['esim-header-cta', 1280, 'flex'],
    ['esim-header-signin', 767, 'none'],
    ['esim-header-signin', 768, 'inline-flex'],
    ['esim-header-signin-label', 767, 'none'],
    ['esim-header-signin-label', 768, 'inline'],
    ['esim-header-locale-label', 639, 'none'],
    ['esim-header-locale-label', 640, 'inline'],
    ['esim-header-locale-chevron', 639, 'none'],
    ['esim-header-locale-chevron', 640, 'block'],
    ['esim-header-account-chevron', 767, 'none'],
    ['esim-header-account-chevron', 768, 'block'],
    ['esim-header-menu', 1280, 'none'],
  ])('styles .%s at %ipx as %s', (name, width, expected) => {
    expect(propertyAt(themeFile('esim', 'theme-pack/tokens.css'), name, width, 'display')).toBe(expected);
  });

  it('opens the menu panel below 1280px', () => {
    const css = themeFile('esim', 'theme-pack/tokens.css');
    expect(propertyAt(css, 'esim-header-menu', 1279, 'display')).not.toBe('none');
  });

  it.each([
    [320, '1rem'],
    [390, '1.25rem'],
    [640, '1.5rem'],
    [1280, '1.75rem'],
  ])('scales the logo to %s as %s', (width, expected) => {
    expect(propertyAt(themeFile('esim', 'theme-pack/tokens.css'), 'esim-header-logo', width, 'height')).toBe(expected);
  });
});

describe.each([
  ['bokmoo', BokmooFooter],
  ['esim', EsimFooter],
] as const)('%s footer leaves room for the mobile bottom navigation', (theme, ThemeFooter) => {
  it('renders the spacer after the footer content and before the bar', () => {
    const { container } = render(<ThemeFooter {...footerProps} />);
    const footer = container.querySelector('footer[data-purpose="site-footer"]');
    const spacer = footer?.querySelector(`.${theme}-footer-dock-space`);
    const bar = [...(footer?.children ?? [])].find((child) => child.classList.contains('fixed'));
    expect(spacer, 'spacer is rendered').toBeTruthy();
    expect(bar, 'the fixed bar is rendered').toBeTruthy();
    expect(spacer!.compareDocumentPosition(bar as Node) & Node.DOCUMENT_POSITION_FOLLOWING, 'bar follows the spacer').toBeTruthy();
    expect(spacer?.getAttribute('aria-hidden')).toBe('true');
    // Content that precedes the spacer: the copyright line is above it, never under the bar.
    expect(footer?.textContent).toContain('Jiffoo');
  });

  it.each([
    ['src/tokens.css'],
    ['theme-pack/tokens.css'],
  ])('reserves the bar under 640px and nothing above, in %s', (file) => {
    const css = themeFile(theme, file);
    expect(propertyAt(css, `${theme}-footer-dock-space`, 390, 'display')).toBe('block');
    expect(propertyAt(css, `${theme}-footer-dock-space`, 639, 'display')).toBe('block');
    expect(propertyAt(css, `${theme}-footer-dock-space`, 640, 'display')).toBe('none');
    // As tall as the bar, home indicator included.
    expect(propertyAt(css, `${theme}-footer-dock-space`, 390, 'height')).toBe('calc(4.75rem + env(safe-area-inset-bottom))');
  });
});

// The shape of the real plans: Hong Kong and Macao are sold together, so neither has a plan
// of its own.
const plan = (code: string, destinations: string[], price: number): EsimApiProduct =>
  ({
    id: `boss-${code}`,
    slug: `boss-${code.toLowerCase()}`,
    name: `${code} plan`,
    description: '',
    price,
    currency: 'USD',
    productKind: 'digital',
    isActive: true,
    images: [],
    variants: [{ id: `boss-${code}-variant`, name: code, salePrice: price, isActive: true }],
    typeData: { provider: 'boss', esim: { bossOdooId: 1, defaultCode: code, destinations, validityDays: 7, data: { type: 'data', gb: 1 } } },
  }) as unknown as EsimApiProduct;

const PLANS: EsimApiProduct[] = [
  plan('HKMO-1GB-7D', ['HK', 'MO'], 2.5),
  plan('KR-1GB-7D', ['KR'], 3.9),
  plan('CN-1GB-7D', ['CN'], 4.9),
  plan('JP-1GB-7D', ['JP'], 4.9),
  plan('SG-1GB-7D', ['SG'], 4.9),
  plan('TH-1GB-7D', ['TH'], 4.9),
  plan('US-1GB-7D', ['US'], 4.9),
  plan('TW-1GB-7D', ['TW'], 4.9),
];

describe('eSIM mall destination picker', () => {
  it('offers Macao beside Hong Kong, without a search', async () => {
    vi.mocked(getEsimProducts).mockReset().mockResolvedValue({ items: PLANS, page: 1, limit: 50, total: PLANS.length });
    render(<RoutePlanner locale="en" />);

    const choose = await screen.findAllByRole('button', { name: 'Choose destinations' });
    fireEvent.click(choose[0] as HTMLElement);

    await waitFor(() => expect(screen.getByRole('button', { name: /^Hong Kong/ })).toBeTruthy());
    expect(screen.getByRole('button', { name: /^Macao/ })).toBeTruthy();
    // No destination with plans is dropped from the unsearched list.
    const offered = screen.getAllByRole('button', { name: /plans$/ });
    expect(offered.map((button) => button.textContent?.replace(/\s*\d+\s*plans$/, '').trim())).toEqual(
      expect.arrayContaining(['Singapore', 'South Korea', 'Thailand', 'Hong Kong', 'Japan', 'Macao', 'United States', 'Mainland China', 'Taiwan']),
    );
  });
});

type ChromeRule = { media: string; selectors: string[]; declarations: Record<string, string> };

/** Minimal reader for the chrome block: rule sets inside `@media`, whose closing brace sits on its own line. */
function parseChromeRules(css: string): ChromeRule[] {
  const block = CHROME_BLOCK.exec(css)?.[0]?.replace(/\/\*[\s\S]*?\*\//g, '') ?? '';
  const rules: ChromeRule[] = [];
  let media = '';
  let selectors: string[] = [];
  let current: ChromeRule | null = null;
  for (const raw of block.split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (current) {
      if (line === '}') {
        rules.push(current);
        current = null;
      } else if (line.includes(':')) {
        const [property, ...rest] = line.replace(/;$/, '').split(':');
        current.declarations[property.trim() as string] = rest.join(':').trim();
      }
    } else if (line.startsWith('@media')) {
      media = line.replace(/^@media\s+/, '').replace(/\s*\{$/, '').trim();
      selectors = [];
    } else if (line === '}') {
      media = '';
      selectors = [];
    } else if (line.endsWith('{')) {
      current = { media, selectors: [...selectors, line.slice(0, -1).trim()], declarations: {} };
      selectors = [];
    } else if (line.endsWith(',')) {
      selectors.push(line.slice(0, -1).trim());
    }
  }
  return rules;
}

function mediaApplies(media: string, width: number): boolean {
  const min = /min-width:\s*(\d+)px/.exec(media);
  const max = /max-width:\s*(\d+)px/.exec(media);
  return (!min || width >= Number(min[1])) && (!max || width <= Number(max[1]));
}

/** Value a single-class rule ends up with at `width`, following source order. */
function propertyAt(css: string, className: string, width: number, property: string): string | undefined {
  let value: string | undefined;
  for (const rule of parseChromeRules(css)) {
    if (rule.selectors.includes(`.${className}`) && mediaApplies(rule.media, width) && rule.declarations[property] !== undefined) {
      value = rule.declarations[property];
    }
  }
  return value;
}
