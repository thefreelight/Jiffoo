import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { storefrontBrand } from '../brands/bokmoo';

vi.mock('../brands/bokmoo/components/LocalPlanCatalog', () => ({ LocalPlanCatalog: () => null }));
vi.mock('../brands/bokmoo/assets/app-reader.webp', () => ({
  default: { src: '/synthetic-app-reader.webp', width: 640, height: 360 },
}));

describe('Bokmoo build input', () => {
  it('renders localized Bokmoo presentation and links to the Core catalog', () => {
    const html = renderToStaticMarkup(createElement(storefrontBrand.HomeIntroduction!, {
      locale: 'zh-Hans', currency: 'USD',
      products: [{ slug: 'bokmoo-ble-v1', name: 'Synthetic Bluetooth Card', price: 17.25 }],
    }));
    expect(html).toContain('一张实体卡，多个 eSIM。');
    expect(html).toContain('href="/zh-Hans/products"');
    expect(html).toContain('/synthetic-app-reader.webp');
    expect(html).toContain('/zh-Hans/products/bokmoo-ble-v1');
    expect(html).toContain('17.25');
    expect(html).toContain('action="/zh-Hans/plans"');
    expect(html).toContain('href="/zh-Hans/plans?destination=JP"');
    expect(html).toContain('href="/zh-Hans/plans?destination=EU"');
    expect(html).not.toContain('esim.bokmoo.com');
    expect(html).toContain('应用示意');
    expect(html).not.toMatch(/88888888888888888888888888888888|eSIM-BLE-000000|Tigo/);
    expect(html).not.toContain('/api/v1/');
  });

  it('reserves commerce pages for Core and exposes the local plan discovery page', () => {
    const pages = storefrontBrand.ContentPages!;
    expect([...pages.keys()]).toEqual(['plans', 'help', 'contact', 'download/app', 'privacy', 'terms']);
    expect(pages.get('products')).toBeUndefined();
    expect(pages.get('checkout')).toBeUndefined();
    expect(pages.get('apps/example')).toBeUndefined();
    expect(renderToStaticMarkup(<>{pages.get('contact')!({ locale: 'en' })}</>))
      .toContain('mailto:support@bokmoo.com');
  });

  it('provides artwork for the known card slug without changing the rest of the catalog', () => {
    expect(storefrontBrand.productArt?.({ slug: 'unrelated-synthetic-product' })).toBeNull();
    expect(renderToStaticMarkup(<>{storefrontBrand.productArt?.({ slug: 'bokmoo-ble-v1' })}</>)).toContain('<svg');
  });
});
