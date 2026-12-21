import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoreRelatedProducts, CoreThemeSections } from '@/components/core-theme-sections';

vi.mock('@/lib/server-api-url', () => ({ buildServerApiUrl: async (path: string) => 'https://unused.test/api/v1' + path }));
vi.mock('@/lib/server-store-context', () => ({ getServerStoreContext: async () => ({ currency: 'EUR' }) }));

afterEach(() => vi.unstubAllGlobals());

describe('Core theme sections in the shared storefront', () => {
  it('keeps merchant section order, localizes internal links and skips untrusted asset and link sources', async () => {
    const markup = renderToStaticMarkup(await CoreThemeSections({ locale: 'zh-Hans', sections: [
      { id: 'banner', type: 'hero-banner', settings: { title: '第一段', link: '/products', image: 'https://unused.test/untrusted.png' } },
      { id: 'note', type: 'text-block', settings: { body: '第二段' } },
      { id: 'offer', type: 'announcement-bar', settings: { text: '第三段', link: '/\\external.test' } },
    ] }));
    expect(markup).toContain('href="/zh-Hans/products"');
    expect(markup).not.toContain('untrusted.png');
    expect(markup).not.toContain('external.test');
    expect(markup.indexOf('第一段')).toBeLessThan(markup.indexOf('第二段'));
    expect(markup.indexOf('第二段')).toBeLessThan(markup.indexOf('第三段'));
  });

  it('loads only the selected manual products and uses the Core store currency', async () => {
    const fetchMock = vi.fn(async (url: URL) => url.pathname.endsWith('/removed')
      ? new Response(null, { status: 404 })
      : Response.json({ success: true, data: { id: 'selected', name: 'Selected product', price: 9, images: [] } }));
    vi.stubGlobal('fetch', fetchMock);
    const markup = renderToStaticMarkup(await CoreThemeSections({ locale: 'en', sections: [
      { id: 'picked', type: 'product-grid', settings: { title: 'Picked', source: 'manual', productIds: ['removed', 'selected', 'selected'] } },
    ] }));
    expect(fetchMock.mock.calls.map(([url]) => url.pathname)).toEqual(['/api/v1/products/removed', '/api/v1/products/selected']);
    expect(markup).toContain('href="/en/products/selected"');
    expect(markup).toContain('€9.00');
  });

  it('uses a category slug to select the Core category, excluding the viewed product and unrelated categories', async () => {
    const fetchMock = vi.fn(async (url: URL) => url.pathname.endsWith('/categories')
      ? Response.json({ success: true, data: { items: [{ id: 'category-id', slug: 'accessories', name: 'Accessories' }], totalPages: 1 } })
      : Response.json({ success: true, data: { items: [
          { id: 'viewed', name: 'Viewed product', price: 12, images: [] },
          { id: 'related', name: 'Related accessory', price: 9, images: [] },
        ] } }));
    vi.stubGlobal('fetch', fetchMock);
    const markup = renderToStaticMarkup(await CoreRelatedProducts({ locale: 'en', categorySlug: 'accessories', productId: 'viewed' }));
    expect(fetchMock.mock.calls[1][0].searchParams.get('category')).toBe('category-id');
    expect(markup).toContain('href="/en/products/related"');
    expect(markup).not.toContain('Viewed product');
  });
});
