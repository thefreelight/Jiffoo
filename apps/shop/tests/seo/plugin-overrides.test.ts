import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applySeoOverrideToMetadata,
  clearSeoOverrideCaches,
  fetchSeoBrandProfile,
  fetchSeoOverride,
  fetchSeoRelatedLinks,
  mergeJsonLdPreservingReviews,
  reportStorefrontNotFound,
} from '@/lib/seo/plugin-overrides';
import { organizationJsonLd } from '@/lib/seo/public-page-metadata';

describe('SEO plugin storefront override consumer', () => {
  beforeEach(() => {
    clearSeoOverrideCaches();
    vi.restoreAllMocks();
  });

  it('fetches live per-locale override from native surface and caches it', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({
        success: true,
        data: {
          hasOverride: true,
          entityType: 'product',
          entityId: 'ble-card',
          locale: 'de',
          metaTitle: 'BOKMOO eSIM-Adapter — eSIM nachrüsten',
          metaDescription: 'Physischer eSIM-Adapter für Handys ohne eSIM.',
          canonicalUrl: 'https://bokmoo.com/de/products/ble-card',
        },
      }),
    );

    const first = await fetchSeoOverride({
      entityType: 'product',
      entityId: 'ble-card',
      locale: 'de',
      origin: 'https://bokmoo.com',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const second = await fetchSeoOverride({
      entityType: 'product',
      entityId: 'ble-card',
      locale: 'de',
      origin: 'https://bokmoo.com',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(first?.metaTitle).toBe('BOKMOO eSIM-Adapter — eSIM nachrüsten');
    expect(second?.metaTitle).toBe('BOKMOO eSIM-Adapter — eSIM nachrüsten');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to Node plugin gateway when native surface returns 404 and fails open on errors', async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes('/api/v1/plugins/seo/store')) {
        return new Response('not found', { status: 404 });
      }
      return Response.json({
        success: true,
        data: {
          hasOverride: true,
          entityType: 'page',
          entityId: 'home',
          locale: 'en',
          metaTitle: 'Live Override Home Title',
        },
      });
    });

    const override = await fetchSeoOverride({
      entityType: 'page',
      entityId: 'home',
      locale: 'en',
      origin: 'https://demo.jiffoo.com',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect(override?.metaTitle).toBe('Live Override Home Title');
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain('/api/v1/extensions/plugin/seo/api/store/effective');

    const failOpen = await fetchSeoOverride({
      entityType: 'page',
      entityId: 'missing',
      locale: 'en',
      origin: 'https://down.example',
      fetchImpl: vi.fn(async () => {
        throw new Error('network down');
      }) as unknown as typeof fetch,
    });
    expect(failOpen).toBeNull();
  });

  it('applies override to Next.js Metadata while keeping existing hreflang alternates', () => {
    const base = {
      title: 'Default Title',
      description: 'Default Description',
      alternates: {
        canonical: 'https://bokmoo.com/en/products/ble-card',
        languages: { en: 'https://bokmoo.com/en/products/ble-card', de: 'https://bokmoo.com/de/products/ble-card' },
      },
    };
    const merged = applySeoOverrideToMetadata(base, {
      entityType: 'product',
      entityId: 'ble-card',
      locale: 'en',
      metaTitle: 'BOKMOO eSIM Adapter',
      metaDescription: 'Use eSIM on non-eSIM phones.',
      robots: 'noindex, follow',
    });
    expect(merged.title).toEqual({ absolute: 'BOKMOO eSIM Adapter' });
    expect(merged.description).toBe('Use eSIM on non-eSIM phones.');
    expect(merged.robots).toEqual({ index: false, follow: true });
    expect(merged.alternates?.languages).toEqual(base.alternates.languages);
  });

  it('strictly preserves existing aggregateRating and review when applying structuredData override', () => {
    const baseJsonLd = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'Old Name',
      aggregateRating: { '@type': 'AggregateRating', ratingValue: '4.9', reviewCount: '110' },
      review: [{ '@type': 'Review', author: { '@type': 'Person', name: 'Lin' }, reviewBody: 'Great card' }],
    });
    const overrideJsonLd = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: 'BOKMOO eSIM Adapter',
      offers: { '@type': 'Offer', price: '39.00', priceCurrency: 'USD' },
    };
    const merged = JSON.parse(mergeJsonLdPreservingReviews(baseJsonLd, overrideJsonLd)) as Record<string, unknown>;
    expect(merged.name).toBe('BOKMOO eSIM Adapter');
    expect((merged.aggregateRating as Record<string, unknown>).ratingValue).toBe('4.9');
    expect(Array.isArray(merged.review)).toBe(true);
  });

  it('enriches organizationJsonLd with businessType, foundingDate, address, and sameAs from Brand Profile', async () => {
    const profile = await fetchSeoBrandProfile(
      'https://bokmoo.com',
      vi.fn(async () =>
        Response.json({
          success: true,
          data: {
            organizationName: 'BOKMOO',
            businessType: 'OnlineStore',
            foundingYear: 2024,
            city: 'Singapore',
            country: 'SG',
            supportEmail: 'support@bokmoo.com',
            socialProfiles: ['https://x.com/bokmoo'],
          },
        }),
      ) as unknown as typeof fetch,
    );
    expect(profile?.businessType).toBe('OnlineStore');
    const org = JSON.parse(
      organizationJsonLd('https://bokmoo.com', profile?.organizationName, {
        businessType: profile?.businessType,
        foundingYear: profile?.foundingYear,
        city: profile?.city,
        country: profile?.country,
        email: profile?.supportEmail,
        sameAs: profile?.socialProfiles,
      }),
    ) as Record<string, unknown>;
    expect(org['@type']).toBe('OnlineStore');
    expect(org.foundingDate).toBe('2024');
    expect((org.address as Record<string, unknown>).addressLocality).toBe('Singapore');
    expect(org.sameAs).toEqual(['https://x.com/bokmoo']);
  });

  it('fetches related internal links and ignores static asset paths in 404 reporting', async () => {
    const links = await fetchSeoRelatedLinks({
      path: '/en/blog/guide',
      locale: 'en',
      origin: 'https://bokmoo.com',
      fetchImpl: vi.fn(async () =>
        Response.json({
          success: true,
          data: {
            items: [{ url: '/en/products/ble-card', anchorText: 'eSIM adapter', template: 'product', reason: 'low-inlinks' }],
          },
        }),
      ) as unknown as typeof fetch,
    });
    expect(links[0]?.anchorText).toBe('eSIM adapter');

    const globalFetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 200 }));
    reportStorefrontNotFound('/favicon.ico');
    reportStorefrontNotFound('/_next/static/chunk.js');
    expect(globalFetch).not.toHaveBeenCalled();

    reportStorefrontNotFound('/en/old-deleted-page');
    await Promise.resolve();
    expect(globalFetch).toHaveBeenCalledWith(
      '/api/v1/plugins/seo/store/redirects/track-404',
      expect.objectContaining({ method: 'POST' }),
    );
  });
});
