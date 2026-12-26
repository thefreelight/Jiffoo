import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import type { ShopTheme, ThemeSection } from '../lib/theme';
import { themeStyle } from '../lib/theme-style';
import { SectionRenderer, sectionRegistry } from '../components/theme-sections';
import { Header } from '../components/header';
import { Footer } from '../components/footer';
import { ImageCarousel } from '../components/image-carousel';
import { sectionsForPage, themePageSlots } from '../lib/page-classes';
import { ThemeShell } from '../components/locale-layout';
import { SECTION_TYPES, themeFontFaces, themeTokensToCss, themeDefaultTokens } from 'shared';
import defaultShop from '../../api/builtin-themes/default-shop/theme.json';
import type { Category, Product, StoreContext } from '../lib/catalog';

vi.mock('server-only', () => ({}));
vi.mock('nuqs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('nuqs')>();
  return { ...actual, useQueryStates: () => [{ sort: 'newest', category: '', inStock: false, page: 1 }, () => Promise.resolve(new URLSearchParams())] };
});


const group: Category = { id: 'c1', slug: 'books', name: 'Books', description: null, productCount: 1 };
const product: Product = {
  id: 'p1', slug: 'novel', name: 'Novel', description: null, categoryName: 'Books',
  categorySlug: 'books', price: 12, images: [], stock: 2,
};
const context: StoreContext = {
  storeName: 'Local Store', logo: null, currency: 'USD', defaultLocale: 'en',
  timezone: 'UTC',
  supportedLocales: ['en', 'zh-Hans', 'zh-Hant'],
};
const section = (type: string, settings: Record<string, unknown>): ThemeSection =>
  ({ id: type, type, settings });
const sections: ThemeSection[] = [
  section('announcement-bar', { text: 'Announcement', link: '/offers' }),
  section('hero-banner', { title: 'Welcome', body: 'New arrivals', image: '/api/v1/themes/sample/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/assets/hero.png',
    alt: 'Hero picture', link: '/products', buttonLabel: 'Shop now' }),
  section('image-carousel', { slides: [{ image: '/api/v1/themes/sample/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/assets/slide.png',
    title: 'Slide one', alt: 'Slide picture', link: '/products' }] }),
  section('category-list', { title: 'Browse books', categoryIds: ['c1'] }),
  section('product-grid', { title: 'Featured', source: 'manual', productIds: ['p1'], count: 1, columns: 3 }),
  section('image-with-text', { title: 'Our story', body: 'Made here', image: '/api/v1/themes/sample/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/assets/story.png',
    alt: 'Workshop', position: 'right', link: '/story' }),
  section('text-block', { title: 'About', body: 'Independent store' }),
  section('feature-list', { items: [{ title: 'Delivery', body: 'Local delivery', icon: 'truck' }] }),
];
const fixture: ShopTheme = {
  schemaVersion: 2, darkAvailable: false, target: 'shop', slug: 'sample', version: '1.0.0',
  packageHash: 'a'.repeat(64),
  tokens: { core: { ...themeDefaultTokens.shop.core, 'font-body': 'brand' }, extras: { ...themeDefaultTokens.shop.extras, primary: '#123456' } },
  fonts: [{ id: 'brand', family: 'Brand Sans', url: '/api/v1/themes/sample/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/fonts/brand.woff2',
    weight: 400, style: 'normal' }],
  copy: {},
  layout: {
    header: { variant: 'logo-center', menu: 'drawer', showSearch: false },
    footer: { columns: [{ title: 'Support', text: 'Help desk', links: [
      { label: 'Contact', href: '/contact' }, { label: 'External', href: 'https://example.org/help' },
    ] }] },
    pages: {
      home: { sections },
      category: { columns: 3, showFilters: false },
      product: { gallery: 'right', showRelatedProducts: true },
    },
    slots: {
      'category.top': [section('text-block', { title: 'Top slot', body: 'Top content' })],
      'category.bottom': [section('text-block', { title: 'Bottom slot', body: 'Bottom content' })],
      'product.bottom': [section('text-block', { title: 'Product slot', body: 'Product content' })],
    },
  },
};
const data = { locale: 'en' as const, currency: 'USD', groups: [group], items: [product] };
const noNavigationDuringRender = () => { throw new Error('Static rendering must not navigate'); };
const renderingRouter = {
  bfcacheId: 'static-render-fixture',
  back: noNavigationDuringRender, forward: noNavigationDuringRender, refresh: noNavigationDuringRender,
  push: noNavigationDuringRender, replace: noNavigationDuringRender, prefetch: noNavigationDuringRender,
};
const markup = (node: React.ReactNode) => renderToStaticMarkup(
  createElement(AppRouterContext.Provider, { value: renderingRouter },
    createElement(PathnameContext.Provider, { value: '/en' },
      createElement(SearchParamsContext.Provider, { value: new URLSearchParams() },
        createElement('div', null, node)))),
);

afterEach(() => vi.restoreAllMocks());

describe('T2 Shop theme rendering', () => {
  it('keeps shared defaults and generated Shop CSS synchronized with both builtin modes', () => {
    expect(themeDefaultTokens.shop).toEqual(defaultShop.tokens);
    const css = readFileSync(resolve(__dirname, '../app/default-tokens.css'), 'utf8');
    expect(css.slice(0, css.indexOf(':root {\n')))
      .toBe(themeStyle(defaultShop as unknown as ShopTheme).trimStart() + '\n');
    expect(css).toContain(':root[data-shop-dark-available="true"][data-color-mode="dark"]');
    expect(css).toContain(':root[data-shop-dark-available="true"][data-color-mode="system"]');
    expect(css).toContain('--shop-canvas: var(--shop-core-ground);');
  });
  it('the body of the storefront takes its font size from the theme token', () => {
    const css = readFileSync(resolve(__dirname, '../app/globals.css'), 'utf8');
    // The merchant sets the base font size of the storefront, so the body reads
    // the token of the theme and never a literal of its own.
    expect(css).toMatch(/body\s*\{[^}]*font-size:\s*var\(--shop-extras-font-size-base\)/);
    expect(css).not.toMatch(/body\s*\{[^}]*font-size:\s*\d/);
  });
  it('B4 font-face accepts hash URLs and rejects semver aliases', () => {
    expect(themeFontFaces(fixture.fonts)).toContain('a'.repeat(64));
    expect(themeFontFaces([{ ...fixture.fonts[0], url: '/api/v1/themes/sample/1.0.0/fonts/brand.woff2' }])).toBe('');
  });
  it('A renders declared content for all eight registered section types', () => {
    expect(Object.keys(sectionRegistry).sort()).toEqual([...SECTION_TYPES].sort());
    const html = markup(sections.map((item) => createElement(SectionRenderer, { key: item.id, section: item, data })));
    for (const content of ['Announcement', 'Welcome', 'New arrivals', 'Shop now', 'Slide one',
      'Browse books', 'Books', 'Featured', 'Novel', 'Our story', 'Made here', 'About',
      'Independent store', 'Delivery', 'Local delivery']) expect(html).toContain(content);
    expect(html).toContain('alt="Hero picture"');
    expect(html).toContain('alt="Slide picture"');
    expect(html).toContain('alt="Workshop"');
    expect(html).toContain('/en/products');
    expect(markup(createElement(SectionRenderer, { section: section('hero-banner',
      { title: 'No alt', image: '/api/v1/themes/sample/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/assets/hero.png' }), data }))).toContain('alt=""');
  });

  it('B renders accessible manual carousel controls without scheduling autoplay', () => {
    const timer = vi.spyOn(globalThis, 'setInterval');
    const timeout = vi.spyOn(globalThis, 'setTimeout');
    const html = markup(createElement(ImageCarousel, { slides: [
      { image: '/api/v1/themes/sample/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/assets/slide.png', title: 'Slide one' },
      { image: '/api/v1/themes/sample/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/assets/second.png', title: 'Slide two' },
    ] }));
    expect(html).toContain('aria-label="Previous slide"');
    expect(html).toContain('aria-label="Next slide"');
    expect(html).toContain('type="button"');
    expect(timer).not.toHaveBeenCalled();
    expect(timeout).not.toHaveBeenCalled();
  });

  it('C renders header modes and footer links with external isolation', () => {
    const header = markup(createElement(Header, { context, locale: 'en', categories: [group],
      loggedIn: false, cartCount: 0, options: fixture.layout.header }));
    expect(header).toContain('aria-expanded="false"');
    expect(header).toContain('justify-center');
    expect(header).not.toContain('role="search"');
    const inline = markup(createElement(Header, { context, locale: 'en', categories: [group],
      loggedIn: false, cartCount: 0, options: { variant: 'logo-left', menu: 'inline', showSearch: true } }));
    expect(inline).toContain('role="search"');
    expect(inline).toContain('class="hidden text-sm md:inline">Categories</span>');
    expect(inline).toContain('aria-haspopup="dialog"');
    expect(inline).not.toContain('overflow-x-auto');
    expect(inline).toContain('<nav aria-label="Categories"');
    const footer = markup(createElement(Footer, { locale: 'en', columns: fixture.layout.footer.columns }));
    expect(footer).toContain('Support');
    expect(footer).toContain('/en/contact');
    expect(footer).toContain('rel="noopener noreferrer"');
  });

  it('S renders the phone Sheet trigger, real cart button and locale options', () => {
    const html = markup(createElement(Header, { context, locale: 'en', categories: [group], loggedIn: true, cartCount: 3 }));
    expect(html).toContain('class="sr-only md:hidden">Open menu</span>');
    expect(html).toContain('class="hidden text-sm md:inline">Categories</span>');
    for (const label of ['Cart (3)', 'Language', 'Account']) expect(html).toContain(`aria-label="${label}"`);
    expect(html).toContain('action="/en/search"');
    expect(html).toContain('method="get"');
    expect(html).toContain('value="zh-Hans"');
  });

  it('S1 honors every header variant, menu, search and authentication combination', () => {
    for (const variant of ['logo-left', 'logo-center'] as const) for (const menu of ['inline', 'drawer'] as const) {
      for (const showSearch of [true, false]) for (const loggedIn of [true, false]) {
        const html = markup(createElement(Header, { context, locale: 'en', categories: [group], loggedIn, cartCount: 3, options: { variant, menu, showSearch } }));
        expect(html).toContain('class="sr-only md:hidden">Open menu</span>');
        expect(html).toContain('class="hidden text-sm md:inline">Categories</span>');
        expect(html).toContain('aria-haspopup="dialog"');
        expect(html).toContain('aria-label="Account"');
        expect(html).toContain(`aria-label="Cart (${loggedIn ? 3 : 0})"`);
        expect(html.includes('role="search"')).toBe(showSearch);
        expect(html.includes('md:order-first md:w-full')).toBe(variant === 'logo-center');
        expect(html.includes('<nav aria-label="Categories"')).toBe(menu === 'inline');
        expect(html).not.toContain('overflow-x-auto');
        for (const locale of context.supportedLocales) expect(html).toContain(`value="${locale}"`);
      }
    }
  });

  it('D emits only validated token CSS and font-face data in the layout style', () => {
    const poisoned: ShopTheme = { ...fixture, tokens: { ...fixture.tokens, extras: { ...fixture.tokens.extras, primary: '#fff;} body{', unknown: 'url(x)' } } };
    const css = themeStyle(poisoned);
    expect(css).not.toContain('@font-face');
    expect(css).toContain('PingFang SC');
    expect(css).toContain('--shop-extras-primary: #171717;');
    expect(css).not.toContain('#fff;} body{');
    expect(css).not.toContain('url(x)');
    expect(css).not.toContain('--shop-unknown');
    const html = markup(createElement(ThemeShell, { context, locale: 'en', navigation: [group],
      theme: poisoned, loggedIn: false, cartCount: 0 }, createElement('main', null, 'Body')));
    expect(html.match(/<style/g)).toHaveLength(1);
  });

  it('U renders one plain theme style without resource precedence or href and replaces changed CSS', () => {
    const render = (theme: ShopTheme) => markup(createElement(ThemeShell, {
      context, locale: 'en', navigation: [group], theme, loggedIn: false, cartCount: 0,
    }));
    const first = render(fixture);
    expect(first).toContain('<style data-shop-theme="">');
    expect(first.match(/<style\b/g)).toHaveLength(1);
    expect(first).not.toContain('precedence=');
    expect(first).not.toMatch(/<style[^>]*href=/);
    expect(render(fixture)).toBe(first);
    const changed = render({ ...fixture, tokens: { ...fixture.tokens, extras: { ...fixture.tokens.extras, primary: '#654321' } } });
    expect(changed).toContain('--shop-extras-primary: #654321;');
    expect(changed).not.toContain('--shop-extras-primary: #123456;');
    expect(changed.match(/<style\b/g)).toHaveLength(1);
  });

  it('G emits complete built-in font stacks for Shop', () => {
    for (const [id, stack] of Object.entries({
      'system-sans': 'system-ui, -apple-system, sans-serif',
      'system-serif': 'Georgia, "Times New Roman", serif',
      outfit: '"Outfit", system-ui, sans-serif',
    })) {
      expect(themeTokensToCss('shop', { ...themeDefaultTokens.shop, core: { ...themeDefaultTokens.shop.core, 'font-body': id, 'font-heading': id } }))
        .toContain(`--shop-core-font-body: ${stack};\n--shop-core-font-heading: ${stack};`);
    }
  });

  it('H uses system fonts for both default and merchant theme declarations', () => {
    for (const theme of [fixture, defaultShop as unknown as ShopTheme]) {
      const css = themeStyle(theme);
      expect(css).toContain('system-ui, -apple-system, BlinkMacSystemFont');
      expect(css).toContain('"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif');
      expect(css).toContain('ui-monospace, SFMono-Regular');
      expect(css).not.toContain('@font-face');
      expect(css).not.toContain('font-geist');
    }
  });

  it('E renders Core defaults for a legitimate absent theme', () => {
    const theme = null;
    const html = markup(createElement(ThemeShell, { context, locale: 'en', navigation: [group],
      theme, loggedIn: false, cartCount: 0 }, createElement('main', null, 'Store works')));
    expect(html).toContain('Store works');
    expect(html).toContain('Local Store');
    expect(html).not.toContain('@font-face');
    expect(themeStyle(theme)).toBe('');
  });

  it('F never assigns sections to cart, checkout, payment, or account pages', () => {
    expect(sectionsForPage('home', fixture.layout)).toHaveLength(8);
    for (const page of ['cart', 'checkout', 'payment', 'account'] as const) {
      expect(themePageSlots[page]).toEqual([]);
      expect(sectionsForPage(page, fixture.layout)).toEqual([]);
    }
  });

  it('G selects category and product slots and honors columns and gallery options', () => {
    expect(sectionsForPage('category', fixture.layout).map((item) => item.settings.title))
      .toEqual(['Top slot', 'Bottom slot']);
    expect(sectionsForPage('product', fixture.layout).map((item) => item.settings.title))
      .toEqual(['Product slot']);
    expect(markup(createElement(SectionRenderer, { section: sections[4], data }))).toContain('sm:grid-cols-3');
    expect(markup(createElement(SectionRenderer, { section: sections[5], data }))).toContain('md:order-2');
    expect(fixture.layout.pages.product.gallery).toBe('right');
    expect(fixture.layout.pages.product.showRelatedProducts).toBe(true);
  });
});
