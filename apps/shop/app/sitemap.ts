/**
 * Sitemap route — generates /sitemap.xml for all indexable storefront URLs.
 * Uses the Next.js App Router sitemap convention (app/sitemap.ts).
 *
 * Contents:
 * - static marketing routes, one entry per store locale, with hreflang
 *   alternates (incl. x-default → the default-locale version);
 * - product detail URLs from the runtime-local SEO surface (native
 *   seo-store adapter or Node core alias), with real `lastmod` timestamps —
 *   a fabricated `now` lastmod makes crawlers ignore the whole sitemap, so
 *   static routes deliberately carry no lastmod at all;
 * - the detail pages the active theme feeds from its own data
 *   (`x-jiffoo-seo.dynamicPages`), such as a game catalog;
 * - the pages the active theme declares for itself (`x-jiffoo-pages`) that
 *   take no parameters, such as a blog or a community hall.
 *
 * Every localized URL is its own entry, not only an alternate of the default
 * locale's entry: Google follows hreflang from any one of them, but several
 * crawlers (Baidu among them) read the `<loc>` list alone and would take the
 * other languages as never submitted. Each entry still carries the full set of
 * alternates, as the sitemap protocol asks.
 *
 * hreflang alternates are emitted for a choice of locales only: a
 * single-locale store has no alternate to send a crawler to.
 */
import type { MetadataRoute } from 'next';
import { resolvePublicOrigin } from '@/lib/server-api-url';
import { storeDefaultLocale, storeLocales } from '@/lib/store-locales';
import { fetchStorefrontSitemapItems } from '@/lib/seo/sitemap-data';
import { declaredDynamicPages, dynamicPagePath, dynamicPagesThemeSlug, loadDynamicPageItems } from '@/lib/seo/dynamic-pages';
import { declaredThemePages, staticThemePages } from '@/lib/themes/theme-pages';
import { storefrontIsNoindex } from '@/lib/seo/indexing';
import { getDeclaredThemeSeo } from '@/lib/themes/theme-seo';
import type { ThemeSeoPages } from 'shared/src/types/theme';

/**
 * Marketing routes the host renders for the active theme. Every embedded theme
 * draws the second list; `pricing` and `how-it-works` are drawn by a theme
 * component that none of them ships today, so the host answers with its "not
 * found" screen. Those two enter the sitemap only when the active theme declares
 * its page copy for them, which is how a theme says the page is its own.
 */
const HOST_ROUTES = ['', 'products', 'contact', 'help', 'privacy', 'terms'];
const HOST_ROUTES_A_THEME_MUST_DECLARE = ['pricing', 'how-it-works'];

export function listedRoutes(declared: ThemeSeoPages | null | undefined = getDeclaredThemeSeo(dynamicPagesThemeSlug())): string[] {
  return [...HOST_ROUTES, ...HOST_ROUTES_A_THEME_MUST_DECLARE.filter((route) => Boolean(declared?.[route]))];
}

type SitemapEntry = MetadataRoute.Sitemap[number];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // A noindex deployment offers crawlers nothing.
  if (storefrontIsNoindex()) return [];

  const origin = await resolvePublicOrigin();
  const locales = storeLocales();

  // hreflang values must be absolute URLs (Google rejects relative ones).
  const alternatesFor = (pathFor: (locale: string) => string): SitemapEntry['alternates'] =>
    locales.length > 1
      ? {
          languages: {
            ...Object.fromEntries(
              locales.map((locale) => [locale, new URL(pathFor(locale), origin).toString()])
            ),
            'x-default': new URL(pathFor(storeDefaultLocale(locales)), origin).toString(),
          },
        }
      : undefined;

  const absoluteUrl = (path: string) => new URL(path, origin).toString();

  // One entry per locale for a page that exists in every locale, the default
  // locale first so that it stays the x-default target a reader sees first.
  const entriesForEveryLocale = (pathFor: (locale: string) => string, entry: (locale: string) => Omit<SitemapEntry, 'url' | 'alternates'>): SitemapEntry[] => {
    const ordered = [storeDefaultLocale(locales), ...locales.filter((locale) => locale !== storeDefaultLocale(locales))];
    return ordered.map((locale) => ({ ...entry(locale), url: absoluteUrl(pathFor(locale)), alternates: alternatesFor(pathFor) }));
  };

  const staticEntries: MetadataRoute.Sitemap = listedRoutes().flatMap((route) => {
    const pathFor = (locale: string) => (route ? `/${locale}/${route}` : `/${locale}`);
    return entriesForEveryLocale(pathFor, () => ({
      changeFrequency: 'weekly' as const,
      priority: route === '' ? 1.0 : route === 'products' ? 0.9 : 0.7,
    }));
  });

  const { items: products } = await fetchStorefrontSitemapItems(origin);
  const productEntries: MetadataRoute.Sitemap = products.flatMap((product) => {
    // An id is one path segment, whatever it contains.
    const productId = encodeURIComponent(product.id);
    const pathFor = (locale: string) => `/${locale}/products/${productId}`;
    return entriesForEveryLocale(pathFor, () => ({
      ...(product.lastmod ? { lastModified: new Date(product.lastmod) } : {}),
      changeFrequency: 'weekly' as const,
      priority: 0.8,
    }));
  });

  const dynamicEntries: MetadataRoute.Sitemap = [];
  for (const page of declaredDynamicPages()) {
    for (const item of await loadDynamicPageItems(page, origin)) {
      const path = dynamicPagePath(page, item);
      if (!path) continue;
      const pathFor = (locale: string) => `/${locale}${path}`;
      dynamicEntries.push(...entriesForEveryLocale(pathFor, () => ({
        changeFrequency: page.changeFrequency ?? 'weekly',
        priority: page.priority ?? 0.6,
      })));
    }
  }

  // The pages the active theme declares for itself and that take no parameters.
  const themeEntries: MetadataRoute.Sitemap = [];
  for (const page of staticThemePages(await declaredThemePages())) {
    const pathFor = (locale: string) => `/${locale}${page.path}`;
    themeEntries.push(...entriesForEveryLocale(pathFor, () => ({ changeFrequency: 'weekly', priority: 0.6 })));
  }

  return [...staticEntries, ...productEntries, ...dynamicEntries, ...themeEntries];
}
