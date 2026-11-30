import { describe, expect, it } from 'vitest';
import { applyProductCopyOverrides, productCopyPathKind } from './product-copy';

const LIST_PAYLOAD = JSON.stringify({
  success: true,
  data: {
    items: [
      { id: 'odoo-product-6', name: 'Bokmoo Card', description: 'Odoo copy for card' },
      { id: 'odoo-product-7', name: 'Bokmoo Bluetooth Card', description: 'Odoo copy for ble' },
    ],
    page: 1,
  },
});

const DETAIL_PAYLOAD = JSON.stringify({
  success: true,
  data: { id: 'odoo-product-7', name: 'Bokmoo Bluetooth Card', description: 'Odoo copy for ble' },
});

describe('productCopyPathKind', () => {
  it('recognizes the product list and detail paths', () => {
    expect(productCopyPathKind('/api/v1/products')).toBe('list');
    expect(productCopyPathKind('/api/v1/products/odoo-product-7')).toBe('detail');
  });

  it('ignores non-product snapshot reads', () => {
    expect(productCopyPathKind('/api/v1/store/context')).toBeNull();
    expect(productCopyPathKind('/api/v1/products/odoo-product-7/variants')).toBeNull();
    expect(productCopyPathKind('/api/v1/admin/products')).toBeNull();
  });
});

describe('applyProductCopyOverrides', () => {
  it('passes payloads through untouched when no overrides exist', () => {
    const overrides = new Map<string, string>();
    expect(applyProductCopyOverrides(LIST_PAYLOAD, overrides)).toBe(LIST_PAYLOAD);
  });

  it('overrides matching items in the list payload and leaves others intact', () => {
    const result = JSON.parse(applyProductCopyOverrides(LIST_PAYLOAD, new Map([['odoo-product-7', 'Admin copy']])));
    const items = result.data.items as Array<{ id: string; description: string }>;
    expect(items[0].description).toBe('Odoo copy for card');
    expect(items[1].description).toBe('Admin copy');
  });

  it('overrides the detail payload description', () => {
    const result = JSON.parse(applyProductCopyOverrides(DETAIL_PAYLOAD, new Map([['odoo-product-7', '管理员写的中文文案']])));
    expect((result.data as { description: string }).description).toBe('管理员写的中文文案');
  });

  it('fails open on malformed payloads', () => {
    expect(applyProductCopyOverrides('not-json', new Map([['x', 'y']])));
  });

  it('runs the locale mapper only for products without an override', () => {
    const localize = (item: unknown) => {
      const product = item as { id: string; description: string };
      return { ...product, description: `localized:${product.id}` };
    };
    const result = JSON.parse(applyProductCopyOverrides(
      LIST_PAYLOAD,
      new Map([['odoo-product-7', 'Admin copy']]),
      localize,
    ));
    const items = result.data.items as Array<{ id: string; description: string }>;
    expect(items[0].description).toBe('localized:odoo-product-6');
    expect(items[1].description).toBe('Admin copy');

    const detail = JSON.parse(applyProductCopyOverrides(DETAIL_PAYLOAD, new Map(), localize));
    expect(detail.data.description).toBe('localized:odoo-product-7');
    // Without overrides and without a mapper the payload is returned as is.
    expect(applyProductCopyOverrides(DETAIL_PAYLOAD, new Map())).toBe(DETAIL_PAYLOAD);
  });
});

// A row saved in the admin may carry a name alone, a description alone, or both.
describe('applyProductCopyOverrides with names', () => {
  const DETAIL_WITH_SLUG = JSON.stringify({
    success: true,
    data: { id: 'odoo-product-7', slug: 'bokmoo-ble-v1', name: 'Bokmoo Bluetooth Card', description: 'Odoo copy for ble' },
  });

  it('overrides the name alone and leaves the synced description and slug as they are', () => {
    const result = JSON.parse(applyProductCopyOverrides(DETAIL_WITH_SLUG, new Map([['odoo-product-7', { name: 'Bokmoo Smart eSIM Card' }]])));
    expect(result.data).toEqual({ id: 'odoo-product-7', slug: 'bokmoo-ble-v1', name: 'Bokmoo Smart eSIM Card', description: 'Odoo copy for ble' });
  });

  it('overrides the description alone and leaves the synced name as it is', () => {
    const result = JSON.parse(applyProductCopyOverrides(DETAIL_PAYLOAD, new Map([['odoo-product-7', { description: 'Admin copy' }]])));
    expect(result.data.name).toBe('Bokmoo Bluetooth Card');
    expect(result.data.description).toBe('Admin copy');
  });

  it('overrides both when the row holds both', () => {
    const result = JSON.parse(applyProductCopyOverrides(DETAIL_PAYLOAD, new Map([['odoo-product-7', { name: '新名字', description: '新描述' }]])));
    expect(result.data.name).toBe('新名字');
    expect(result.data.description).toBe('新描述');
  });

  it('overrides names in the list payload and leaves other products intact', () => {
    const result = JSON.parse(applyProductCopyOverrides(LIST_PAYLOAD, new Map([['odoo-product-7', { name: 'Bokmoo Smart eSIM Card' }]])));
    const items = result.data.items as Array<{ id: string; name: string; description: string }>;
    expect(items[0]).toEqual({ id: 'odoo-product-6', name: 'Bokmoo Card', description: 'Odoo copy for card' });
    expect(items[1]).toEqual({ id: 'odoo-product-7', name: 'Bokmoo Smart eSIM Card', description: 'Odoo copy for ble' });
  });

  it('treats a bare string as a description-only override, as callers passing one have always meant', () => {
    const result = JSON.parse(applyProductCopyOverrides(DETAIL_PAYLOAD, new Map([['odoo-product-7', 'Admin copy']])));
    expect(result.data.name).toBe('Bokmoo Bluetooth Card');
    expect(result.data.description).toBe('Admin copy');
  });

  it('overrides nothing for a row that holds neither field, so the synced copy stays', () => {
    const overrides = new Map<string, { name: string | null; description: string | null }>([['odoo-product-7', { name: null, description: null }]]);
    expect(applyProductCopyOverrides(DETAIL_PAYLOAD, overrides)).toBe(DETAIL_PAYLOAD);
    const blank = new Map<string, { name: string; description: string }>([['odoo-product-7', { name: '', description: '' }]]);
    expect(applyProductCopyOverrides(DETAIL_PAYLOAD, blank)).toBe(DETAIL_PAYLOAD);
  });

  it('still runs the locale mapper for a product whose row holds a name only when the mapper is asked for', () => {
    // A name-only row overrides the name; the description stays the synced one, so it is not localized either:
    // the operator's row is the override for that product as a whole.
    const localize = (item: unknown) => ({ ...(item as object), description: 'localized' });
    const result = JSON.parse(applyProductCopyOverrides(DETAIL_PAYLOAD, new Map([['odoo-product-7', { name: 'Bokmoo Smart eSIM Card' }]]), localize));
    expect(result.data.name).toBe('Bokmoo Smart eSIM Card');
    expect(result.data.description).toBe('Odoo copy for ble');
    const untouched = JSON.parse(applyProductCopyOverrides(DETAIL_PAYLOAD, new Map(), localize));
    expect(untouched.data.description).toBe('localized');
  });
});
