import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MetadataRoute } from 'next';
import sitemap from '@/app/sitemap';
import robots from '@/app/robots';
import { generatePublicPageMetadata } from '@/lib/seo/public-page-metadata';
import { DECLARED_THEME_DYNAMIC_PAGES } from '@/lib/themes/theme-seo';

const FEED = [{ id: '2048', title: '2048', desc: 'Join the numbers.' }, { id: 'pelican-bike', title: 'Pelican Bike' }, { title: 'no id' }];
const ORIGIN = 'https://shop.example';

/** No SEO plugin surface on this store, so only the host's own routes are listed. */
function stubNetwork() {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('feed.example')) return new Response(JSON.stringify(FEED), { status: 200 });
    return new Response(null, { status: 404 });
  }));
}

function registerFeedTheme() {
  (DECLARED_THEME_DYNAMIC_PAGES as Record<string, unknown>)['test-portal'] = [
    { path: '/games/:id', sources: ['https://feed.example/games.json'], idField: 'id', priority: 0.5, changeFrequency: 'daily' },
  ];
  vi.stubEnv('THEME_SLUG_PIN', 'test-portal');
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SHOP_URL', ORIGIN);
  stubNetwork();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  delete (DECLARED_THEME_DYNAMIC_PAGES as Record<string, unknown>)['test-portal'];
});

describe('robots', () => {
  it('lets a public storefront be crawled and names its sitemap', async () => {
    const rules = (await robots()) as MetadataRoute.Robots;
    expect(rules.sitemap).toBe(`${ORIGIN}/sitemap.xml`);
    expect(rules.rules).toMatchObject({ userAgent: '*', allow: '/' });
    const disallow: string[] = (rules.rules as { disallow: string[] }).disallow;
    expect(disallow).toEqual(expect.arrayContaining(['/api/', '/en/auth', '/en/profile', '/zh-Hans/checkout']));
  });

  it('keeps a noindex deployment out of every index', async () => {
    vi.stubEnv('SHOP_NOINDEX', '1');
    expect(await robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } });
  });
});

describe('sitemap', () => {
  it('lists the public routes once on a single-locale store, without hreflang alternates', async () => {
    vi.stubEnv('NEXT_PUBLIC_FALLBACK_SUPPORTED_LOCALES', 'zh-Hans');
    const entries: MetadataRoute.Sitemap = await sitemap();
    expect(entries.map((entry) => new URL(entry.url).pathname)).toEqual([
      // The catalog page is listed; pricing and how-it-works wait for a theme that renders them.
      '/zh-Hans', '/zh-Hans/products', '/zh-Hans/contact', '/zh-Hans/help', '/zh-Hans/privacy', '/zh-Hans/terms',
    ]);
    expect(entries.every((entry) => entry.alternates === undefined)).toBe(true);
  });

  it('announces alternates only when the store offers a choice', async () => {
    vi.stubEnv('NEXT_PUBLIC_FALLBACK_SUPPORTED_LOCALES', 'en,zh-Hans');
    const [home] = await sitemap();
    expect(home.url).toBe(`${ORIGIN}/en`);
    expect(home.alternates?.languages).toEqual({
      en: `${ORIGIN}/en`,
      'zh-Hans': `${ORIGIN}/zh-Hans`,
      'x-default': `${ORIGIN}/en`,
    });
  });

  it('lists every localized page as its own entry, not only as an alternate of the default locale', async () => {
    vi.stubEnv('NEXT_PUBLIC_FALLBACK_SUPPORTED_LOCALES', 'en,zh-Hans,ja');
    const entries = await sitemap();
    const paths = entries.map((entry) => new URL(entry.url).pathname);
    // Six marketing pages × three locales; the default locale's copy of each comes first.
    expect(paths.slice(0, 6)).toEqual(['/en', '/zh-Hans', '/ja', '/en/products', '/zh-Hans/products', '/ja/products']);
    expect(paths).toHaveLength(18);
    expect(new Set(paths).size).toBe(18);
    for (const locale of ['en', 'zh-Hans', 'ja']) {
      expect(paths).toContain(`/${locale}/contact`);
    }
    // Each localized entry still carries the whole set of alternates, pointing at the same page.
    const jaHome = entries.find((entry) => entry.url === `${ORIGIN}/ja`)!;
    expect(jaHome.alternates?.languages).toEqual({
      en: `${ORIGIN}/en`, 'zh-Hans': `${ORIGIN}/zh-Hans`, ja: `${ORIGIN}/ja`, 'x-default': `${ORIGIN}/en`,
    });
    // And keeps the page's own settings.
    expect(jaHome).toMatchObject({ changeFrequency: 'weekly', priority: 1.0 });
  });

  it('lists the product pages of every locale with the same lastmod and alternates', async () => {
    vi.stubEnv('NEXT_PUBLIC_FALLBACK_SUPPORTED_LOCALES', 'en,zh-Hans');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/v1/plugins/seo/store/sitemap')) {
        return new Response(JSON.stringify({ success: true, data: { items: [{ id: 'odoo-product-7', lastmod: '2026-11-30T10:00:00Z' }] } }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    }));
    const entries = await sitemap();
    const products = entries.filter((entry) => entry.url.includes('/products/'));
    expect(products.map((entry) => new URL(entry.url).pathname)).toEqual(['/en/products/odoo-product-7', '/zh-Hans/products/odoo-product-7']);
    expect(products[0].lastModified).toEqual(products[1].lastModified);
    expect(products[1].priority).toBe(0.8);
    expect(products[1].alternates?.languages?.['zh-Hans']).toBe(`${ORIGIN}/zh-Hans/products/odoo-product-7`);
  });

  it('lists a page the active theme feeds itself in every locale', async () => {
    vi.stubEnv('NEXT_PUBLIC_FALLBACK_SUPPORTED_LOCALES', 'en,ja');
    registerFeedTheme();
    const entries = await sitemap();
    expect(entries.filter((entry) => entry.url.includes('/games/2048')).map((entry) => new URL(entry.url).pathname)).toEqual(['/en/games/2048', '/ja/games/2048']);
  });

  it('lists every item of the pages the active theme feeds itself', async () => {
    vi.stubEnv('NEXT_PUBLIC_FALLBACK_SUPPORTED_LOCALES', 'zh-Hans');
    registerFeedTheme();
    const entries = await sitemap();
    const game = entries.find((entry) => entry.url === `${ORIGIN}/zh-Hans/games/2048`);
    expect(game).toMatchObject({ changeFrequency: 'daily', priority: 0.5 });
    expect(entries.some((entry) => entry.url === `${ORIGIN}/zh-Hans/games/pelican-bike`)).toBe(true);
    // An item without an id has no page.
    expect(entries.filter((entry) => entry.url.includes('/games/'))).toHaveLength(2);
  });

  it('is empty on a noindex deployment', async () => {
    vi.stubEnv('SHOP_NOINDEX', '1');
    expect(await sitemap()).toEqual([]);
  });
});

describe('generatePublicPageMetadata', () => {
  it('names the offered locales in hreflang, with x-default on the default locale', () => {
    const metadata = generatePublicPageMetadata({ route: 'privacy', locale: 'zh-Hant', origin: ORIGIN });
    expect(metadata.alternates).toEqual({
      canonical: `${ORIGIN}/zh-Hant/privacy`,
      languages: {
        en: `${ORIGIN}/en/privacy`,
        'zh-Hans': `${ORIGIN}/zh-Hans/privacy`,
        'zh-Hant': `${ORIGIN}/zh-Hant/privacy`,
        ja: `${ORIGIN}/ja/privacy`,
        ko: `${ORIGIN}/ko/privacy`,
        fr: `${ORIGIN}/fr/privacy`,
        de: `${ORIGIN}/de/privacy`,
        'x-default': `${ORIGIN}/en/privacy`,
      },
    });
    expect(metadata.openGraph?.locale).toBe('zh_TW');
  });

  it('emits no hreflang on a single-locale store and uses that locale for social', () => {
    vi.stubEnv('NEXT_PUBLIC_FALLBACK_SUPPORTED_LOCALES', 'zh-Hans');
    const metadata = generatePublicPageMetadata({ route: 'home', locale: 'zh-Hans', origin: ORIGIN });
    expect(metadata.alternates).toEqual({ canonical: `${ORIGIN}/zh-Hans` });
    expect(metadata.openGraph?.locale).toBe('zh_CN');
  });
});
