import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '../app/bff/bokmoo/plans/[slug]/route';

const state = vi.hoisted(() => ({
  brand: { id: 'bokmoo' },
  product: vi.fn(),
  store: vi.fn(),
}));
vi.mock('storefront-build-brand', () => ({ storefrontBrand: state.brand }));
vi.mock('@/lib/catalog', () => ({ productBySlug: state.product, readStoreContext: state.store }));
vi.mock('@/lib/availability-boundary', () => ({ deferredAvailability: (operation: () => unknown) => operation() }));

const slug = 'bokmoo-qa-loc-jp-1gb-7d';
function request(input = slug, locale = 'en') {
  return GET(new Request(`http://shop.local/bff/bokmoo/plans/${slug}?locale=${locale}`),
    { params: Promise.resolve({ slug: input }) });
}

function product(sourceSnapshotSha256: string) {
  return {
    slug,
    name: 'Synthetic Core plan',
    price: 4,
    variants: [{
      skuCode: 'LOC-JP-1GB-7D',
      attributes: {
        esim: { destinations: ['JP'], validityDays: 7, data: { gb: 1 } },
        bokmooCatalogQa: { sourceSnapshotSha256, catalogGroup: 1, sourceProductId: 'external-example' },
      },
    }],
  };
}

describe('Bokmoo Shop route for public facts', () => {
  beforeEach(() => {
    state.brand.id = 'bokmoo';
    state.product.mockReset();
    state.store.mockReset().mockResolvedValue({ supportedLocales: ['en'] });
  });

  it('returns only validated coverage, allowance, and validity without raw Core metadata', async () => {
    state.product.mockResolvedValue(product('3831fec1e6cc6ade2e3a96d274c8b0674943201a2494d67f249538b271f81ebb'));
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({ success: true, data: { destinations: ['JP'], gb: 1, validityDays: 7 } });
    expect(state.product).toHaveBeenCalledWith('en', slug);
  });

  it('rejects unrelated builds, malformed slugs, and locales unsupported by this store', async () => {
    state.brand.id = 'default';
    expect((await request()).status).toBe(404);
    state.brand.id = 'bokmoo';
    expect((await request('bokmoo-qa-/%2F')).status).toBe(404);
    expect((await request('unrelated-product')).status).toBe(404);
    expect((await request(slug, 'en&locale=en')).status).toBe(404);
    expect(state.store).not.toHaveBeenCalled();
    expect((await request(slug, 'zh-Hans')).status).toBe(404);
    expect(state.product).not.toHaveBeenCalled();
  });

  it('does not expose product details without the accepted provenance', async () => {
    state.product.mockResolvedValue(product('unverified-snapshot'));
    const response = await request();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ success: false, error: { code: 'NOT_FOUND' } });
  });
});
