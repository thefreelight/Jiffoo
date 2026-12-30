import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const SNAPSHOT_SHA256 = '3831fec1e6cc6ade2e3a96d274c8b0674943201a2494d67f249538b271f81ebb';
export const SOURCE_URL = 'https://api.bokmoo.com/api/v1/products';
export const SAMPLE_SKUS = Object.freeze(['LOC-AU-1GB-7D', 'HKMO-1GB-7D', 'BOKMOO-CARD-V1']);
const QA_DESCRIPTIONS = [
  'Travel eSIM data plan. Check coverage before choosing.',
  'Travel eSIM data plan. Compare data allowances.',
  'Travel eSIM data plan. Review plan validity.',
];
export const QA_MARKER = 'bokmooCatalogQa';
const PROTECTED_PORTS = new Set(['18447', '18448']);
const SEARCH_BUCKET_SIZE = 80;
const CODE = /^[A-Za-z0-9_.-]{1,64}$/;
const LOCALES = ['en', 'zh-Hans', 'zh-Hant'];
const PLATFORM_KINDS = { digital: 'digital', goods: 'physical' };

function require(condition, message) {
  if (!condition) throw new Error(message);
}

const lower = value => value.toLowerCase();
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const integer = value => Number.isSafeInteger(value) && value >= 0;
const money = value => typeof value === 'number' && Number.isFinite(value) && value > 0
  && /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(String(value));
const sortObject = value => Array.isArray(value) ? value.map(sortObject)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sortObject(value[key])]))
    : value;
const same = (a, b) => JSON.stringify(sortObject(a)) === JSON.stringify(sortObject(b));

export async function loadSnapshot(path = new URL('./bokmoo-catalog.snapshot.json', import.meta.url)) {
  const bytes = await readFile(path);
  require(createHash('sha256').update(bytes).digest('hex') === SNAPSHOT_SHA256,
    'Snapshot SHA-256 does not match the accepted Bokmoo fixture');
  const snapshot = JSON.parse(bytes.toString('utf8'));
  require(snapshot.snapshotVersion === 1 && Array.isArray(snapshot.products)
    && snapshot.responses[0]?.url === SOURCE_URL, 'Unexpected Bokmoo snapshot format or source');
  return snapshot;
}

export function buildPlan(snapshot, { scope = 'sample', categoryIds, qaStock = 5, defaultLocale = 'en' } = {}) {
  require(scope === 'sample' || scope === 'full', 'Scope must be sample or full');
  require(categoryIds && nonempty(categoryIds.digital) && nonempty(categoryIds.goods)
    && categoryIds.digital !== categoryIds.goods, 'Supply distinct digital and physical category IDs explicitly');
  require(Number.isSafeInteger(qaStock) && qaStock >= 1 && qaStock <= 100,
    'Explicit QA stock must be an integer between 1 and 100');
  require(LOCALES.includes(defaultLocale), 'Unsupported Core default locale');
  const sourceIds = new Set();
  const variantIds = new Set();
  const skuCodes = new Set();
  const slugs = new Set();
  // Derive groups from the complete snapshot, independent of input and selected scope order.
  const catalogGroups = new Map(snapshot.products.filter(product => product.productKind === 'digital')
    .map(product => product.variants[0].skuCode.toUpperCase()).sort()
    .map((sku, index) => [sku, Math.floor(index / SEARCH_BUCKET_SIZE) + 1]));
  const counts = { products: 0, variants: 0, uniqueSkus: 0, digital: 0, goods: 0 };
  const entries = snapshot.products.map(product => {
    require(CODE.test(product.id) && !sourceIds.has(product.id) && nonempty(product.name)
      && /^[a-z0-9-]+$/.test(product.slug) && !slugs.has(product.slug)
      && Object.hasOwn(PLATFORM_KINDS, product.productKind) && Array.isArray(product.variants)
      && product.variants.length === 1 && product.isActive === true && integer(product.stock),
    'Invalid or duplicate source product');
    sourceIds.add(product.id);
    slugs.add(product.slug);
    const variant = product.variants[0];
    require(CODE.test(variant.id) && !variantIds.has(variant.id) && CODE.test(variant.skuCode)
      && !skuCodes.has(lower(variant.skuCode)) && nonempty(variant.name) && variant.isActive === true
      && integer(variant.baseStock) && money(variant.salePrice) && variant.salePrice === product.price,
    `Invalid or duplicate source variant on ${product.id}`);
    variantIds.add(variant.id);
    skuCodes.add(lower(variant.skuCode));
    const isDigital = product.productKind === 'digital';
    const kind = PLATFORM_KINDS[product.productKind];
    require(product.requiresShipping === !isDigital, `Source shipping/type disagreement on ${product.id}`);
    const spuCode = `BOKMOO-QA-${product.id.toUpperCase()}`;
    require(CODE.test(spuCode), `Source identifier is incompatible with Core SPU code: ${product.id}`);
    counts.products++;
    counts.variants++;
    counts[product.productKind]++;
    const origin = {
      sourceUrl: SOURCE_URL,
      sourceSnapshotSha256: SNAPSHOT_SHA256,
      sourceProductId: product.id,
      sourceVariantId: variant.id,
      sourceSlug: product.slug,
      sourceProductKind: product.productKind,
      sourcePrice: variant.salePrice,
      sourceProductStock: product.stock,
      sourceVariantStock: variant.baseStock,
      sourceUpdatedAt: product.sourceUpdatedAt,
      sourceObservedAtUtc: snapshot.responses[0].observedAtUtc,
    };
    if (product.currency !== undefined) origin.sourceCurrency = product.currency;
    const entry = { sku: variant.skuCode, spuCode, slug: `bokmoo-qa-${product.slug}`, categoryId: categoryIds[product.productKind],
      type: kind, requiresShipping: product.requiresShipping, origin,
      action: isDigital ? 'candidate' : 'hold_currency_unverified' };
    if (!isDigital) {
      require(product.currency == null && product.publicDetail?.currency == null,
        `Physical currency contract changed: ${product.id}`);
      entry.publicCard = {
        name: product.name, description: product.description, images: product.images,
        variantName: variant.name, attributes: variant.attributes,
      };
      return entry;
    }
    require(product.currency === 'USD' && product.typeData?.provider === 'boss',
      `Digital source price is not confirmed USD: ${product.id}`);
    const esim = variant.attributes?.esim;
    require(esim && same(esim, product.typeData.esim) && esim.defaultCode === variant.skuCode
      && Number.isSafeInteger(esim.bossOdooId) && esim.bossOdooId > 0
      && Number.isSafeInteger(esim.validityDays) && esim.validityDays > 0
      && esim.data?.type === 'data' && Number.isFinite(esim.data?.gb) && esim.data.gb > 0
      && Array.isArray(esim.destinations) && esim.destinations.length > 0
      && esim.destinations.every(code => /^[A-Z]{2}$/.test(code)),
    `Invalid public eSIM attributes: ${product.id}`);
    // Keep source fulfillment promises in the fixture, not in the QA storefront.
    const catalogGroup = catalogGroups.get(variant.skuCode.toUpperCase());
    require(catalogGroup >= 1 && catalogGroup <= 3, `No bounded search group for ${product.id}`);
    origin.catalogGroup = catalogGroup;
    const description = QA_DESCRIPTIONS[catalogGroup - 1];
    const translations = LOCALES.filter(locale => locale !== defaultLocale
      && nonempty(product.localizedCopy?.[locale]?.name)).map(locale => ({
      locale, name: product.localizedCopy[locale].name, description,
    }));
    entry.body = {
      name: product.localizedCopy?.[defaultLocale]?.name ?? product.name,
      description, spuCode, slug: entry.slug, categoryId: entry.categoryId,
      productType: kind, requiresShipping: false, isActive: false,
      translations,
      variants: [{
        name: product.localizedCopy?.[defaultLocale]?.variantNames?.[variant.id] ?? variant.name,
        skuCode: variant.skuCode, salePrice: variant.salePrice, stock: qaStock, isActive: true,
        attributes: { ...variant.attributes, [QA_MARKER]: origin },
      }],
    };
    return entry;
  });
  counts.uniqueSkus = skuCodes.size;
  require(same(counts, { products: 231, variants: 231, uniqueSkus: 231, digital: 229, goods: 2 }),
    'Snapshot failed the expected product, variant, SKU or kind counts');
  const selected = scope === 'full' ? entries : SAMPLE_SKUS.map(code => entries.find(entry => entry.sku === code));
  require(selected.every(Boolean), 'Representative sample not found in the snapshot');
  return { sourceUrl: SOURCE_URL, snapshotSha256: SNAPSHOT_SHA256, scope, counts, defaultLocale, qaStock,
    categoryIds: { ...categoryIds }, selected };
}

export function createApiClient(origin, options = {}) {
  const url = new URL(origin);
  require(['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    && url.port && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash,
  'Use an explicitly ported loopback Core origin');
  require(!PROTECTED_PORTS.has(url.port), 'Protected Core resource port is outside Bokmoo QA scope');
  require(nonempty(options.token), 'BOKMOO_QA_ADMIN_TOKEN is required for online preflight');
  require(url.origin === options.approvedOrigin, 'Core origin does not match BOKMOO_QA_APPROVED_ORIGIN');
  return async (path, { method = 'GET', body } = {}) => {
    require(path.startsWith('/api/v1/') && !path.includes('://'), 'Invalid Core API path');
    const response = await fetch(new URL(path, url), {
      method, redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Accept: 'application/json',
        ...(path.startsWith('/api/v1/admin/') ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null);
    // Never include server response content, credentials or request headers in errors.
    const code = payload?.error?.code;
    require(response.ok && payload?.success === true && payload.data !== undefined,
      `${method} ${path.split('?')[0]} failed (HTTP ${response.status}${typeof code === 'string' && /^[A-Z0-9_]{1,70}$/.test(code) ? `: ${code}` : ''})`);
    return payload.data;
  };
}

const ADMIN = '/api/v1/admin/products';
const getAdminProduct = (api, id) => api(`${ADMIN}/${encodeURIComponent(id)}`);

async function listAll(api, filter = {}) {
  const items = [];
  const ids = new Set();
  let expected;
  let pages;
  for (let page = 1; page <= (pages ?? 1); page++) {
    const query = new URLSearchParams({ limit: '100', page: String(page), sortBy: 'createdAt', sortOrder: 'asc', ...filter });
    const result = await api(`${ADMIN}?${query}`);
    require(Array.isArray(result.items) && result.page === page && integer(result.total)
      && integer(result.totalPages) && result.totalPages <= 50 && result.limit === 100
      && result.totalPages === Math.ceil(result.total / 100)
      && result.items.length === Math.min(100, result.total - (page - 1) * 100), 'Incomplete Admin product pagination');
    expected ??= result.total;
    pages ??= result.totalPages;
    require(result.total === expected && result.totalPages === pages, 'Admin catalog changed during preflight');
    for (const product of result.items) {
      require(nonempty(product.id) && !ids.has(product.id), 'Duplicate or invalid Admin product identifier');
      ids.add(product.id);
      items.push(product);
    }
  }
  require(items.length === expected, 'Incomplete Admin product listing');
  return items;
}

function verifyDetail(product, entry, { expectedActive, initialStock } = {}) {
  const variant = product.variants?.[0];
  const body = entry.body;
  const desired = body.variants[0];
  require(product.spuCode === entry.spuCode && product.slug === entry.slug && product.currency === 'USD'
    && product.categoryId === entry.categoryId && product.requiresShipping === false
    && product.name === body.name && product.description === body.description
    && typeof product.isActive === 'boolean'
    && (expectedActive === undefined || product.isActive === expectedActive)
    && product.variants?.length === 1 && variant.skuCode === entry.sku && variant.salePrice === desired.salePrice
    && variant.name === desired.name && variant.isActive === true && integer(variant.stock)
    && (initialStock === undefined || variant.stock === initialStock)
    && same(variant.attributes, desired.attributes)
    && same([...product.translations ?? []].sort((a, b) => a.locale.localeCompare(b.locale)),
      [...body.translations].sort((a, b) => a.locale.localeCompare(b.locale))),
  `Admin readback mismatch for ${entry.sku}; the tool does not overwrite existing data`);
}

async function checkType(api, id, entry) {
  const items = await listAll(api, { search: entry.sku, productType: 'digital' });
  require(items.some(product => product.id === id),
    `Core did not confirm a digital product for ${entry.sku}; activation stopped`);
}

async function boundedMap(items, operation) {
  const result = [];
  for (let index = 0; index < items.length; index += 4) {
    result.push(...await Promise.all(items.slice(index, index + 4).map(operation)));
  }
  return result;
}

export async function preflight(api, plan, { expectedStore } = {}) {
  require(nonempty(expectedStore), 'Set BOKMOO_QA_EXPECTED_STORE to the approved QA store name');
  const store = await api('/api/v1/store/context');
  require(store.storeName === expectedStore && store.currency === 'USD' && store.defaultLocale === plan.defaultLocale,
    'Unexpected QA store identity, currency or default locale');
  await Promise.all(Object.entries(plan.categoryIds).map(async ([kind, id]) => {
    const category = await api(`${ADMIN}/categories/${encodeURIComponent(id)}`);
    require(category.id === id && nonempty(category.slug), `Invalid explicit ${kind} category mapping`);
  }));
  const listing = await listAll(api);
  const data = await boundedMap(listing, async product => {
    const detail = await getAdminProduct(api, product.id);
    require(detail.id === product.id && detail.spuCode === product.spuCode && Array.isArray(detail.variants),
      'Inconsistent Admin product list and detail during conflict preflight');
    return detail;
  });
  const spUs = new Map();
  const skus = new Map();
  const slugs = new Map();
  for (const product of data) {
    require(nonempty(product.spuCode) && nonempty(product.slug), 'Invalid existing Admin product identity');
    require(!spUs.has(lower(product.spuCode)) && !slugs.has(product.slug), 'Duplicate existing Core product identity');
    spUs.set(lower(product.spuCode), product);
    slugs.set(product.slug, product);
    for (const variant of product.variants) {
      require(nonempty(variant.skuCode) && !skus.has(lower(variant.skuCode)),
        'Invalid or duplicate existing Core SKU');
      skus.set(lower(variant.skuCode), product);
    }
  }
  const digitalIds = new Set((await listAll(api, { productType: 'digital' })).map(product => product.id));
  return plan.selected.map(entry => {
    const bySku = skus.get(lower(entry.sku));
    const bySpu = spUs.get(lower(entry.spuCode));
    const bySlug = slugs.get(entry.slug);
    if (!entry.body) return { sku: entry.sku, action: entry.action, ...(bySku ? { existingCoreId: bySku.id } : {}) };
    if (bySku || bySpu || bySlug) {
      require(bySku && bySku.id === bySpu?.id && bySku.id === bySlug?.id
        && bySku.variants?.[0]?.attributes?.[QA_MARKER]?.sourceProductId === entry.origin.sourceProductId,
      `SKU, SPU or slug belongs to a different product: ${entry.sku}`);
      require(digitalIds.has(bySku.id),
        `Existing Core product type is not confirmed digital: ${entry.sku}; no writes performed`);
      verifyDetail(bySku, entry);
      return { sku: entry.sku, action: bySku.isActive ? 'unchanged_active' : 'unchanged_inactive',
        coreId: bySku.id, coreStock: bySku.variants[0].stock };
    }
    return { sku: entry.sku, action: 'create_inactive' };
  });
}

async function verifyPublicProduct(api, id, entry) {
  const publicProduct = await api(`/api/v1/products/${encodeURIComponent(id)}`);
  const variant = publicProduct.variants?.[0];
  require(publicProduct.id === id && publicProduct.slug === entry.slug && publicProduct.requiresShipping === false
    && publicProduct.price === entry.body.variants[0].salePrice && publicProduct.variants?.length === 1
    && variant.skuCode === entry.sku && variant.salePrice === entry.body.variants[0].salePrice
    && same(variant.attributes, entry.body.variants[0].attributes),
  `Public Core product detail readback did not match ${entry.sku}`);
}

export async function applyPlan(api, plan, options = {}) {
  const actions = await preflight(api, plan, options);
  if (plan.scope === 'full') {
    require(SAMPLE_SKUS.slice(0, 2).every(sku => actions.some(action => action.sku === sku && action.coreId)),
      'Complete and verify the digital sample rows before full QA apply');
  }
  const imported = [];
  for (const [index, action] of actions.entries()) {
    const entry = plan.selected[index];
    if (!entry.body) {
      imported.push(action);
      continue;
    }
    let id = action.coreId;
    let active = action.action === 'unchanged_active';
    let resultAction = action.action;
    if (action.action === 'create_inactive') {
      const created = await api(ADMIN, { method: 'POST', body: entry.body });
      require(nonempty(created.id), `Core create did not return a product ID: ${entry.sku}`);
      id = created.id;
      await checkType(api, id, entry);
      verifyDetail(await getAdminProduct(api, id), entry, { expectedActive: false, initialStock: plan.qaStock });
      resultAction = 'created_inactive';
    }
    if (options.activate === true && !active) {
      await checkType(api, id, entry);
      await api(`${ADMIN}/${encodeURIComponent(id)}`, { method: 'PUT', body: { isActive: true } });
      verifyDetail(await getAdminProduct(api, id), entry, { expectedActive: true });
      active = true;
      resultAction = action.action === 'create_inactive' ? 'created_and_activated' : 'activated_existing';
    }
    if (active) await verifyPublicProduct(api, id, entry);
    imported.push({ sku: entry.sku, action: resultAction, coreId: id });
  }
  return imported;
}
