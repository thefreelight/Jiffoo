import { describe, expect, it } from 'vitest';
import { storefrontBrandEntry } from '../lib/brand-build.cjs';
import { storefrontBrand as defaultBrand } from '../brands/default';

describe('storefront brand composition', () => {
  it('selects the Core-only input when unset and rejects unknown or inherited names', () => {
    expect(storefrontBrandEntry()).toBe('./brands/default/index.tsx');
    expect(storefrontBrandEntry('bokmoo')).toBe('./brands/bokmoo/index.tsx');
    for (const selection of ['', '../bokmoo', 'constructor']) {
      expect(() => storefrontBrandEntry(selection)).toThrow('Unknown JIFFOO_STOREFRONT_BRAND');
    }
    expect(defaultBrand).toEqual({ id: 'default' });
  });

});
