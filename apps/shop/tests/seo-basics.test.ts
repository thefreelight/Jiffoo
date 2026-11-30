import { describe, expect, it } from 'vitest';

import { PRIVATE_PAGE_METADATA } from '@/lib/seo/indexing';
import { breadcrumbLabel, generateBreadcrumbStructuredData, generateProductStructuredData } from '@/lib/seo-utils';
import { parseOrganizationDeclaration } from '@/lib/themes/theme-seo';
import { titleWithBrandOnce } from '@/lib/seo/public-page-metadata';
import { listedRoutes } from '../app/sitemap';

describe('private and utility routes', () => {
  it('stay out of the index while their links stay followable', () => {
    expect(PRIVATE_PAGE_METADATA).toEqual({ robots: { index: false, follow: true } });
  });
});

describe('structured data', () => {
  it('gives a product an offer that names the page and the condition', () => {
    const product = JSON.parse(generateProductStructuredData({ name: 'Demo <Card>', description: 'A <b>card</b>', slug: 'demo', path: '/ja/products/demo', baseUrl: 'https://shop.example.com', imageUrl: 'https://shop.example.com/media/demo.jpg', price: 40, sku: 'SKU-1', brand: 'Demo' }));
    expect(product.offers).toEqual({ '@type': 'Offer', url: 'https://shop.example.com/ja/products/demo', price: '40', priceCurrency: 'USD', availability: 'https://schema.org/InStock', itemCondition: 'https://schema.org/NewCondition' });
    expect(product).toMatchObject({ image: 'https://shop.example.com/media/demo.jpg', sku: 'SKU-1', url: 'https://shop.example.com/ja/products/demo' });
  });

  it('never lets a value close the script tag', () => {
    expect(generateProductStructuredData({ name: 'A', description: '</script><script>alert(1)</script>', slug: 'a', path: '/en/products/a', baseUrl: 'https://shop.example.com' })).not.toContain('</script>');
  });

  it('names the trail in the page language', () => {
    const trail = JSON.parse(generateBreadcrumbStructuredData([
      { name: breadcrumbLabel('ja', 'home'), url: 'https://shop.example.com/ja' },
      { name: breadcrumbLabel('ja', 'products'), url: 'https://shop.example.com/ja/products' },
      { name: 'デモカード', url: 'https://shop.example.com/ja/products/demo' },
    ]));
    expect(trail.itemListElement.map((item: { name: string; position: number }) => `${item.position}:${item.name}`)).toEqual(['1:ホーム', '2:製品', '3:デモカード']);
    expect(breadcrumbLabel('fr', 'home')).toBe('Accueil');
    expect(breadcrumbLabel('xx', 'products')).toBe('Products');
  });
});

describe('the business details a theme declares', () => {
  it('keep only what is real and usable', () => {
    expect(parseOrganizationDeclaration({ logo: '/logo.png', email: ' support@example.com ', sameAs: ['https://x.com/demo', 'not a url', 42] })).toEqual({ logo: '/logo.png', email: 'support@example.com', sameAs: ['https://x.com/demo'] });
    expect(parseOrganizationDeclaration({ sameAs: [] })).toBeUndefined();
    expect(parseOrganizationDeclaration(undefined)).toBeUndefined();
  });
});

describe('titles', () => {
  it('carry the brand once', () => {
    expect(titleWithBrandOnce('Bokmoo Bluetooth Card', 'Bokmoo')).toEqual({ absolute: 'Bokmoo Bluetooth Card' });
    expect(titleWithBrandOnce('China Mainland eSIM — 1 GB, 7 Days', 'BOKMOO')).toBe('China Mainland eSIM — 1 GB, 7 Days');
    expect(titleWithBrandOnce('Plans', '')).toBe('Plans');
  });
});

describe('the marketing routes a sitemap lists', () => {
  it('are the ones the host can render for every theme, plus those the active theme declares', () => {
    expect(listedRoutes(null)).toEqual(['', 'products', 'contact', 'help', 'privacy', 'terms']);
    expect(listedRoutes()).toEqual(['', 'products', 'contact', 'help', 'privacy', 'terms']);
    expect(listedRoutes({ pricing: { en: { title: 'Plans', description: 'Plans.' } } })).toEqual(['', 'products', 'contact', 'help', 'privacy', 'terms', 'pricing']);
  });
});
