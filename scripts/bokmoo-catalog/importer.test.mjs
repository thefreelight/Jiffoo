import test from 'node:test';
import assert from 'node:assert/strict';
import { applyPlan, buildPlan, createApiClient, loadSnapshot, preflight, SAMPLE_SKUS, SNAPSHOT_SHA256 } from './importer.mjs';

const snapshot = await loadSnapshot();
const categoryIds = { digital: 'cat-digital', goods: 'cat-cards' };
const plan = (scope = 'sample') => buildPlan(snapshot, { scope, categoryIds, qaStock: 7 });
const expectedStore = 'Bokmoo fixture QA';

function fakeCore({ products = [], currency = 'USD', stripProductType = false, changeShipping = false } = {}) {
  const inventory = new Map(products.map(product => [product.id, structuredClone(product)]));
  const writes = [];
  const api = async (path, { method = 'GET', body } = {}) => {
    const url = new URL(path, 'https://qa.example');
    const prefix = '/api/v1/admin/products';
    const last = url.pathname.split('/').at(-1);
    if (url.pathname === '/api/v1/store/context') return { storeName: expectedStore, currency, defaultLocale: 'en' };
    if (url.pathname.startsWith(`${prefix}/categories/`)) return { id: last, slug: last };
    if (url.pathname === prefix && method === 'GET') {
      const sought = url.searchParams.get('search')?.toLowerCase();
      const type = url.searchParams.get('productType');
      const page = Number(url.searchParams.get('page'));
      const limit = Number(url.searchParams.get('limit'));
      const matching = [...inventory.values()].filter(p => (!type || p.productType === type)
        && (!sought || p.variants.some(v => v.skuCode.toLowerCase().includes(sought))));
      return { items: matching.slice((page - 1) * limit, page * limit).map(p => ({
        id: p.id, spuCode: p.spuCode, skuCode: p.variants[0].skuCode,
      })), page, limit, total: matching.length, totalPages: Math.ceil(matching.length / limit) };
    }
    if (method === 'POST' && url.pathname === prefix) {
      writes.push({ method, body });
      const product = { ...structuredClone(body), id: `local-${inventory.size + 1}`, currency };
      if (stripProductType) product.productType = 'physical';
      if (changeShipping) product.requiresShipping = true;
      inventory.set(product.id, product);
      return { id: product.id };
    }
    if (method === 'PUT') {
      writes.push({ method, body });
      Object.assign(inventory.get(last), body);
    }
    const found = inventory.get(last);
    assert.ok(found);
    if (url.pathname.startsWith(prefix)) {
      const { productType: _omittedByAdmin, ...admin } = structuredClone(found);
      return admin;
    }
    assert.ok(found.isActive, 'Public detail must not serve inactive products');
    return { ...structuredClone(found), price: found.variants[0].salePrice };
  };
  return { api, inventory, writes };
}

test('accepted fixture is preserved and full planning is deterministic across all 231 rows', () => {
  const full = plan('full');
  assert.equal(full.snapshotSha256, SNAPSHOT_SHA256);
  assert.deepEqual(full.counts, { products: 231, variants: 231, uniqueSkus: 231, digital: 229, goods: 2 });
  assert.deepEqual(full, plan('full'));
  assert.equal(full.selected.filter(entry => entry.body).length, 229);
  for (const entry of full.selected) {
    const product = snapshot.products.find(p => p.id === entry.origin.sourceProductId);
    assert.equal(entry.origin.sourcePrice, product.variants[0].salePrice);
    if (!entry.body) {
      assert.equal(entry.action, 'hold_currency_unverified');
      assert.equal(entry.type, 'physical');
      assert.equal(entry.requiresShipping, true);
      assert.equal(entry.origin.sourceCurrency, undefined);
      continue;
    }
    assert.equal(entry.body.isActive, false);
    assert.equal(entry.body.productType, 'digital');
    assert.equal(entry.body.requiresShipping, false);
    assert.equal(entry.body.variants[0].stock, 7);
    assert.equal(entry.body.variants[0].salePrice, product.variants[0].salePrice);
    assert.deepEqual(entry.body.variants[0].attributes.esim.destinations, product.typeData.esim.destinations);
  }
  const sample = plan();
  assert.deepEqual(sample.selected.map(p => p.sku), SAMPLE_SKUS);
  assert.deepEqual(sample.selected.slice(0, 2).map(p => p.body.variants[0].attributes.esim.destinations.length), [1, 2]);
});

test('search groups are bounded and use identical payloads for sample, full and reordered input', () => {
  const groups = [0, 0, 0];
  const customerCopy = [
    'Travel eSIM data plan. Check coverage before choosing.',
    'Travel eSIM data plan. Compare data allowances.',
    'Travel eSIM data plan. Review plan validity.',
  ];
  const full = plan('full');
  const bySku = new Map(full.selected.map(entry => [entry.sku, entry]));
  for (const entry of full.selected.filter(row => row.body)) {
    const group = entry.body.variants[0].attributes.bokmooCatalogQa.catalogGroup;
    assert.ok(Number.isInteger(group) && group >= 1 && group <= 3);
    assert.equal(entry.body.description, customerCopy[group - 1]);
    assert.ok(entry.body.translations.every(copy => copy.description === entry.body.description));
    groups[group - 1]++;
  }
  assert.deepEqual(groups, [80, 80, 69]);
  for (const entry of plan().selected) assert.deepEqual(entry, bySku.get(entry.sku));
  const reversed = buildPlan({ ...snapshot, products: [...snapshot.products].reverse() },
    { scope: 'full', categoryIds, qaStock: 7 });
  for (const entry of reversed.selected) assert.deepEqual(entry, bySku.get(entry.sku));
});

test('preflight detects a non-default variant SKU conflict and never writes', async () => {
  const conflict = { id: 'other', spuCode: 'OTHER', slug: 'other',
    variants: [{ skuCode: 'not-the-collision' }, { skuCode: SAMPLE_SKUS[0].toLowerCase() }] };
  const { api, writes } = fakeCore({ products: [conflict] });
  await assert.rejects(preflight(api, plan(), { expectedStore }), /belongs to a different product/);
  assert.deepEqual(writes, []);
});

test('write flow creates inactive, proves digital, activates only on request and never restores consumed stock', async () => {
  const { api, inventory, writes } = fakeCore();
  const source = plan();
  assert.deepEqual((await preflight(api, source, { expectedStore })).map(item => item.action),
    ['create_inactive', 'create_inactive', 'hold_currency_unverified']);
  assert.deepEqual(writes, []);
  const first = await applyPlan(api, source, { expectedStore });
  assert.deepEqual(first.map(item => item.action), ['created_inactive', 'created_inactive', 'hold_currency_unverified']);
  assert.deepEqual(writes.map(({ method, body }) => [method, body.isActive]), [['POST', false], ['POST', false]]);
  inventory.get(first[0].coreId).variants[0].stock = 1;
  const second = await applyPlan(api, source, { expectedStore, activate: true });
  assert.deepEqual(second.map(item => item.action), ['activated_existing', 'activated_existing', 'hold_currency_unverified']);
  assert.deepEqual(writes.slice(2).map(row => row.body), [{ isActive: true }, { isActive: true }]);
  assert.equal(inventory.get(first[0].coreId).variants[0].stock, 1);
  assert.equal(inventory.size, 2);
  const again = await applyPlan(api, source, { expectedStore, activate: true });
  assert.deepEqual(again.map(item => item.action), ['unchanged_active', 'unchanged_active', 'hold_currency_unverified']);
  assert.deepEqual(again.slice(0, 2).map(item => item.coreId), first.slice(0, 2).map(item => item.coreId));
  assert.equal(writes.length, 4);
});

test('missing digital readback or wrong shipping never enables or continues to a second create', async () => {
  for (const [fault, message] of [[{ stripProductType: true }, /did not confirm a digital product/],
    [{ changeShipping: true }, /Admin readback mismatch/]]) {
    const { api, inventory, writes } = fakeCore(fault);
    await assert.rejects(applyPlan(api, plan(), { expectedStore, activate: true }), message);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].method, 'POST');
    assert.equal(writes[0].body.isActive, false);
    assert.ok([...inventory.values()].every(product => product.isActive === false));
  }
});

test('store identity and currency are checked before reads and writes; full apply requires imported digital samples', async () => {
  const cny = fakeCore({ currency: 'CNY' });
  await assert.rejects(applyPlan(cny.api, plan(), { expectedStore }), /identity, currency or default locale/);
  assert.deepEqual(cny.writes, []);
  const empty = fakeCore();
  await assert.rejects(applyPlan(empty.api, plan('full'), { expectedStore }), /verify the digital sample rows/);
  assert.deepEqual(empty.writes, []);
});

test('real API transport will not present a token to an unapproved or non-loopback origin', () => {
  assert.throws(() => createApiClient('https://api.bokmoo.com:444', { token: 'fixture', approvedOrigin: 'https://api.bokmoo.com:444' }),
    /loopback/);
  assert.throws(() => createApiClient('http://localhost:3107', { token: 'fixture', approvedOrigin: 'http://localhost:3108' }),
    /approved_origin/i);
  for (const origin of ['http://localhost:18447', 'http://127.0.0.1:18448']) {
    assert.throws(() => createApiClient(origin, { token: 'fixture', approvedOrigin: origin }), /protected/i);
  }
});
