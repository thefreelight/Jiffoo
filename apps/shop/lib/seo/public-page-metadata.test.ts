/**
 * Tests for public page SEO metadata (P1-1 acceptance lock).
 *
 * Locks the contract: every indexable public route emits a unique title and
 * description, a self-declared canonical, hreflang alternates for both
 * locales, and an OG locale that matches the page language.
 */

import { describe, expect, it } from 'vitest';
import { generatePublicPageMetadata, homeJsonLd, homeStructuredData, organizationJsonLd } from '@/lib/seo/public-page-metadata';

const ORIGIN = 'https://remoteradar.cc/';

describe('generatePublicPageMetadata', () => {
  it('emits a unique title and description per route', () => {
    const home = generatePublicPageMetadata({ route: 'home', locale: 'en', origin: ORIGIN });
    const pricing = generatePublicPageMetadata({ route: 'pricing', locale: 'en', origin: ORIGIN });
    const privacy = generatePublicPageMetadata({ route: 'privacy', locale: 'en', origin: ORIGIN });
    expect(home.title).not.toBe(pricing.title);
    expect(pricing.title).not.toBe(privacy.title);
    expect(home.description).not.toBe(pricing.description);
  });

  it('emits self canonical and both-locale hreflang alternates', () => {
    const pricing = generatePublicPageMetadata({ route: 'pricing', locale: 'en', origin: ORIGIN });
    expect(pricing.alternates?.canonical).toBe('https://remoteradar.cc/en/pricing');
    const languages = pricing.alternates?.languages as Record<string, string> | undefined;
    expect(languages?.en).toBe('https://remoteradar.cc/en/pricing');
    expect(languages?.['zh-Hant']).toBe('https://remoteradar.cc/zh-Hant/pricing');
  });

  it('localizes the description and OG locale for zh-Hant', () => {
    const zh = generatePublicPageMetadata({ route: 'pricing', locale: 'zh-Hant', origin: ORIGIN });
    const en = generatePublicPageMetadata({ route: 'pricing', locale: 'en', origin: ORIGIN });
    expect(zh.description).not.toBe(en.description);
    expect(zh.openGraph?.locale).toBe('zh_TW');
    expect(en.openGraph?.locale).toBe('en_US');
  });

  it('uses summary_large_image twitter cards and per-page OG urls', () => {
    const page = generatePublicPageMetadata({ route: 'help', locale: 'en', origin: ORIGIN });
    expect((page.twitter as { card?: string } | undefined)?.card).toBe('summary_large_image');
    expect(page.openGraph?.url).toBe('https://remoteradar.cc/en/help');
  });

  it('emits WebSite and Organization JSON-LD for the home page', () => {
    const website = JSON.parse(homeJsonLd(ORIGIN));
    const org = JSON.parse(organizationJsonLd(ORIGIN));
    expect(website['@type']).toBe('WebSite');
    expect(org['@type']).toBe('Organization');
    expect(String(website.url)).toContain('remoteradar.cc');
  });

  it('uses the active theme page copy for title, description and social tags, with {brand} filled in', () => {
    const home = generatePublicPageMetadata({
      route: 'home',
      locale: 'en',
      origin: ORIGIN,
      brandName: 'Bokmoo',
      copy: { title: '{brand} eSIM — One Trip', description: 'Route-first eSIM mall by {brand}.' },
    });

    // A title that already names the brand is absolute: the layout's " | brand" template must not repeat it.
    expect(home.title).toEqual({ absolute: 'Bokmoo eSIM — One Trip' });
    expect(home.description).toBe('Route-first eSIM mall by Bokmoo.');
    expect(home.openGraph?.title).toBe('Bokmoo eSIM — One Trip');
    expect((home.twitter as { description?: string } | undefined)?.description).toBe('Route-first eSIM mall by Bokmoo.');
    // The theme only supplies words: canonical and hreflang stay the route's own.
    expect(home.alternates?.canonical).toBe('https://remoteradar.cc/en');
  });

  it('names the brand once in a title, whichever way it arrives', () => {
    const named = generatePublicPageMetadata({ route: 'pricing', locale: 'en', origin: ORIGIN, brandName: 'Bokmoo', copy: { title: 'Bokmoo plans', description: 'Plans.' } });
    const unnamed = generatePublicPageMetadata({ route: 'pricing', locale: 'en', origin: ORIGIN, brandName: 'Bokmoo', copy: { title: 'Plans for every trip', description: 'Plans.' } });
    expect(named.title).toEqual({ absolute: 'Bokmoo plans' });
    // A title without the brand stays a plain string, so the template appends it once.
    expect(unnamed.title).toBe('Plans for every trip');
  });

  it('points the home canonical and every hreflang target at the address that answers 200 (no trailing slash)', () => {
    const home = generatePublicPageMetadata({ route: 'home', locale: 'zh-Hans', origin: ORIGIN, brandName: 'Bokmoo' });
    expect(home.alternates?.canonical).toBe('https://remoteradar.cc/zh-Hans');
    const languages = home.alternates?.languages as Record<string, string>;
    for (const [locale, target] of Object.entries(languages)) {
      expect(target.endsWith('/'), `${locale} ${target}`).toBe(false);
      if (locale === 'x-default') continue;
      expect(target).toBe(`https://remoteradar.cc/${locale}`);
    }
    expect(languages['x-default']).toBe('https://remoteradar.cc/en');
  });

  it('leaves the defaults untouched when the theme declares nothing for the route', () => {
    const defaults = generatePublicPageMetadata({ route: 'home', locale: 'en', origin: ORIGIN, brandName: 'Bokmoo' });

    expect(generatePublicPageMetadata({ route: 'home', locale: 'en', origin: ORIGIN, brandName: 'Bokmoo', copy: null })).toEqual(defaults);
    expect(generatePublicPageMetadata({ route: 'home', locale: 'en', origin: ORIGIN, brandName: 'Bokmoo', copy: undefined })).toEqual(defaults);
  });

  it('describes the home page with the resolved description in JSON-LD', () => {
    expect(JSON.parse(homeJsonLd(ORIGIN, 'Bokmoo', 'Route-first eSIM mall by Bokmoo.')).description).toBe('Route-first eSIM mall by Bokmoo.');
    expect(JSON.parse(homeJsonLd(ORIGIN, 'Bokmoo', undefined)).description).toBe(JSON.parse(homeJsonLd(ORIGIN, 'Bokmoo')).description);
  });

  it('builds the search entry point in the page\u2019s own language', () => {
    expect(JSON.parse(homeJsonLd(ORIGIN, 'Bokmoo', undefined, 'ja')).potentialAction.target.urlTemplate).toBe('https://remoteradar.cc/ja/search?q={search_term_string}');
  });

  it('ships the home structured data as one JSON block holding both objects', () => {
    const block = homeStructuredData({
      origin: ORIGIN,
      brandName: 'Bokmoo',
      description: 'Cards <script>alert(1)</script> and eSIM plans',
      locale: 'de',
      organization: { logo: '/bokmoo-icon-512x512.png', sameAs: ['https://x.com/bokmoo'], email: 'support@bokmoo.com', languages: ['en', 'zh-Hans', 'de'] },
    });
    expect(block).not.toContain('<');
    expect(block).toContain('\\u003cscript>');
    const parsed = JSON.parse(block);
    expect(parsed['@graph'].map((entry: { '@type': string }) => entry['@type'])).toEqual(['WebSite', 'Organization']);
    expect(parsed['@graph'][0].potentialAction.target.urlTemplate).toBe('https://remoteradar.cc/de/search?q={search_term_string}');
    expect(parsed['@graph'][1]).toMatchObject({ logo: 'https://remoteradar.cc/bokmoo-icon-512x512.png', sameAs: ['https://x.com/bokmoo'], contactPoint: { email: 'support@bokmoo.com', availableLanguage: ['en', 'zh', 'de'] } });
  });

  it('says nothing about networks or contacts a store has not declared', () => {
    const org = JSON.parse(organizationJsonLd(ORIGIN, 'Bokmoo'));
    expect(org).not.toHaveProperty('sameAs');
    expect(org).not.toHaveProperty('contactPoint');
    expect(org.logo).toBe('https://remoteradar.cc/icon-512x512.png');
  });

  it('uses the 1200x630 wide OG share card for bokmoo and supports the /sale campaign route', () => {
    const bokmooHome = generatePublicPageMetadata({ route: 'home', locale: 'zh-Hans', origin: 'https://bokmoo.com', brandName: 'BOKMOO', themeSlug: 'bokmoo' });
    expect(bokmooHome.openGraph?.images).toEqual([
      { url: 'https://bokmoo.com/bokmoo-og-1200x630.png', width: 1200, height: 630, alt: 'BOKMOO' },
    ]);
    expect(bokmooHome.twitter?.images).toEqual(['https://bokmoo.com/bokmoo-og-1200x630.png']);

    const salePage = generatePublicPageMetadata({ route: 'sale', locale: 'zh-Hans', origin: 'https://bokmoo.com', brandName: 'BOKMOO', themeSlug: 'bokmoo' });
    expect(salePage.alternates?.canonical).toBe('https://bokmoo.com/zh-Hans/sale');
    expect(salePage.openGraph?.url).toBe('https://bokmoo.com/zh-Hans/sale');
  });
});
