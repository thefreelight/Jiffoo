import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Product } from '@/lib/catalog';
import { localPlans, filterLocalPlans, planFacts } from '../brands/bokmoo/lib/plans';
import { LocalPlanCatalog } from '../brands/bokmoo/components/LocalPlanCatalog';

const api = vi.hoisted(() => ({
  response: vi.fn(),
}));
vi.mock('@/lib/catalog', () => ({
  getStoreContext: async () => ({ currency: 'USD' }),
}));
vi.mock('@/lib/core-transport', () => ({ serverCoreResponse: api.response }));
vi.mock('@/lib/availability-boundary', () => ({ withAvailability: (read: () => unknown) => read() }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams('destination=JP') }));

const snapshotSha256 = '3831fec1e6cc6ade2e3a96d274c8b0674943201a2494d67f249538b271f81ebb';
function product(sku: string, destinations: string[], gb: number, validityDays: number, catalogGroup = 1): Product {
  return {
    id: sku, slug: `bokmoo-qa-${sku.toLowerCase()}`, name: `Synthetic ${sku}`, description: null,
    categoryName: null, categorySlug: null, price: 6.5, stock: 2, images: [],
    variants: [{
      id: sku + '-v', name: 'Synthetic plan', skuCode: sku, salePrice: 6.5, stock: 2,
      attributes: { esim: { destinations, validityDays, data: { gb } }, bokmooCatalogQa: { sourceSnapshotSha256: snapshotSha256, catalogGroup } },
    }],
  };
}

function group(items: Product[], total = items.length) {
  return Response.json({ data: { items, page: 1, totalPages: Math.ceil(total / 100), total } });
}

describe('Bokmoo local plan discovery', () => {
  const japan = product('LOC-JP-1GB-7D', ['JP'], 1, 7);
  const asia = product('APAC-10GB-30D', ['JP', 'SG'], 10, 30);
  const europe = product('EU-5GB-15D', ['DE', 'FR'], 5, 15);
  const unrelated = { ...japan, id: 'unverified', slug: 'other-product' };

  it('matches country names and region groups without adding unobserved coverage', () => {
    const plans = localPlans([japan, asia, europe, unrelated]);
    expect(filterLocalPlans(plans, '日本', '', 'zh-Hans').map(p => p.id)).toEqual([asia.id, japan.id]);
    expect(filterLocalPlans(plans, '', 'EU', 'en').map(p => p.id)).toEqual([europe.id]);
    expect(filterLocalPlans(plans, 'Asia Pacific', '', 'en').map(p => p.id)).toEqual([asia.id]);
    expect(filterLocalPlans(plans, 'Vietnam', '', 'en')).toEqual([]);
    expect(localPlans([japan, asia, europe, unrelated])).toHaveLength(3);
    expect(planFacts({ ...japan.variants![0], isActive: false })).toBeUndefined();
    expect(planFacts({ ...japan.variants![0], attributes: { esim: japan.variants![0].attributes?.esim } })).toBeUndefined();
  });

  it('reads the approved Core search groups and renders a stable server placeholder', async () => {
    api.response.mockResolvedValueOnce(group([japan, europe, unrelated]))
      .mockResolvedValueOnce(group([])).mockResolvedValueOnce(group([]));
    const html = renderToStaticMarkup(await LocalPlanCatalog({ locale: 'en' }));
    const paths = api.response.mock.calls.slice(-3);
    const phrases = [
      'Travel eSIM data plan. Check coverage before choosing.',
      'Travel eSIM data plan. Compare data allowances.',
      'Travel eSIM data plan. Review plan validity.',
    ];
    expect(paths).toHaveLength(3);
    for (const [index, [path]] of paths.entries()) {
      const url = new URL(path, 'http://shop.local');
      expect(url.pathname).toBe('/products/search');
      expect(url.searchParams.get('limit')).toBe('100');
      expect(url.searchParams.get('page')).toBe('1');
      expect(url.searchParams.get('q')).toBe(phrases[index]);
    }
    expect(html).toContain('Find your travel eSIM');
    expect(html).toContain('Loading plans');
    expect(html).not.toContain('Synthetic LOC-JP-1GB-7D');
  });

  it('rejects groups that are incomplete or exceed the single page limit', async () => {
    for (const result of [group([japan, japan]), group([japan], 101)]) {
      api.response.mockResolvedValueOnce(result).mockResolvedValueOnce(group([])).mockResolvedValueOnce(group([]));
      await expect(LocalPlanCatalog({ locale: 'en' })).rejects.toThrow('incomplete group');
    }
  });

  it('rejects fixture products returned by a group that does not match their provenance', async () => {
    api.response.mockResolvedValueOnce(group([])).mockResolvedValueOnce(group([japan])).mockResolvedValueOnce(group([]));
    await expect(LocalPlanCatalog({ locale: 'en' })).rejects.toThrow('mismatched catalog group provenance');
  });

});
