import { type NativeAuthEnv, type NativeSessionUser } from './auth';
import { ADMIN_PERMISSIONS } from '../../../packages/shared/src/domain/rbac';
import { requireAdminPermission } from './admin-access';
import { loadProductCopyOverrides } from './product-copy';

type ProductEnv = NativeAuthEnv & { DB: D1Database };

/** Below this many units a product counts as low on stock, here and in the inventory figures. */
export const DEFAULT_LOW_STOCK_THRESHOLD = 5;

/** The threshold asked for, or the default; anything that is not a positive number gets the default. */
export function lowStockThresholdOf(value: string | null | undefined): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : DEFAULT_LOW_STOCK_THRESHOLD;
}

const READ_ONLY_MESSAGE = 'Native instances manage the product catalog through deployment pipelines (e.g. Odoo catalog sync). Product mutations from the admin console are not available.';

const DESCRIPTION_MAX_LENGTH = 5000;
/** A storefront name is a title, not a paragraph. */
const NAME_MAX_LENGTH = 200;

export interface SnapshotVariant {
  id?: string;
  name?: string | null;
  skuCode?: string | null;
  salePrice?: number;
  baseStock?: number;
  isActive?: boolean;
  attributes?: Record<string, unknown> | null;
}

export interface SnapshotProduct {
  id: string;
  name: string;
  slug?: string;
  description?: string | null;
  productKind?: string;
  requiresShipping?: boolean;
  stock?: number;
  price?: number;
  isActive?: boolean;
  sourceUpdatedAt?: string;
  images?: string[];
  variants?: SnapshotVariant[];
}

// The native catalog is the deployed snapshot of /api/v1/products (kept fresh
// by snapshot import / Odoo catalog sync), so admin reads project that payload
// instead of querying tables that native instances do not maintain.
export async function loadCatalogItems(env: ProductEnv): Promise<SnapshotProduct[]> {
  const row = await env.DB.prepare(
    "SELECT payload FROM core_api_snapshots WHERE request_path = '/api/v1/products' LIMIT 1",
  ).first<{ payload: string }>();
  if (!row?.payload) return [];
  try {
    const envelope = JSON.parse(row.payload) as { data?: unknown };
    const data = envelope?.data;
    if (Array.isArray(data)) return data as SnapshotProduct[];
    const items = (data as { items?: unknown } | null)?.items;
    return Array.isArray(items) ? items as SnapshotProduct[] : [];
  } catch {
    return [];
  }
}

export function toIsoTimestamp(value: string | undefined): string {
  if (!value) return new Date(0).toISOString();
  // Snapshot timestamps look like "2026-08-24 10:13:56" (UTC, space-separated).
  const normalized = value.includes('T') ? value : value.replace(' ', 'T');
  return /[zZ]|[+-]\d{2}:\d{2}$/.test(normalized) ? normalized : `${normalized}Z`;
}

export function primaryVariant(item: SnapshotProduct): SnapshotVariant | null {
  if (!item.variants || item.variants.length === 0) return null;
  return item.variants.find((variant) => variant.isActive) ?? item.variants[0];
}

// Both names a product goes by are searchable: the one the storefront shows and
// the synced one, so an operator finds the product either way.
function searchBlob(item: SnapshotProduct, overrides?: Awaited<ReturnType<typeof loadProductCopyOverrides>>): string {
  const sku = primaryVariant(item)?.skuCode ?? '';
  const override = overrides?.get(item.id);
  const overriddenName = typeof override === 'object' ? override.name ?? '' : '';
  return `${item.name} ${overriddenName} ${item.slug ?? ''} ${item.id} ${sku}`.toLowerCase();
}

export async function tryNativeAdminProducts(request: Request, env: ProductEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (!/^\/api\/v1\/admin\/products(?:\/|$)/.test(url.pathname)) return null;

  // Storefront copy is admin-owned: the description and name endpoints are the
  // write paths. Each upserts its own field into native_product_copy_overrides,
  // which wins at read time over whatever the Odoo catalog sync last pushed, and
  // leaves the other field of the row as it was.
  const copyMatch = url.pathname.match(/^\/api\/v1\/admin\/products\/([^/]+)\/(description|name)\/?$/);
  if (request.method !== 'GET' && !(request.method === 'PUT' && copyMatch)) {
    // Writes must not silently fall through to the fallback origin: on native
    // instances that would mutate a different deployment's catalog.
    return Response.json(
      { success: false, error: { code: 'NATIVE_CATALOG_READ_ONLY', message: READ_ONLY_MESSAGE } },
      { status: 501, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-products' } },
    );
  }

  const productsGate = await requireAdminPermission(request, env, request.method === 'PUT' ? ADMIN_PERMISSIONS.PRODUCTS_WRITE : ADMIN_PERMISSIONS.PRODUCTS_READ);
  if (!productsGate.ok) return productsGate.response;
  const admin = productsGate.admin;

  if (request.method === 'PUT' && copyMatch) {
    return saveCopyOverride(env, copyMatch[2] as 'description' | 'name', decodeURIComponent(copyMatch[1]), request, admin);
  }

  const overrides = await loadProductCopyOverrides(env.DB);
  const items = await loadCatalogItems(env);

  const statsMatch = url.pathname.match(/^\/api\/v1\/admin\/products\/stats\/?$/);
  if (statsMatch) {
    const threshold = lowStockThresholdOf(url.searchParams.get('lowStockThreshold'));
    const active = items.filter((item) => item.isActive !== false);
    const stocks = items.map((item) => item.stock ?? 0);
    return Response.json({ success: true, data: { metrics: {
      totalProducts: items.length,
      activeProducts: active.length,
      lowStockProducts: stocks.filter((stock) => stock > 0 && stock <= threshold).length,
      outOfStockProducts: stocks.filter((stock) => stock === 0).length,
      totalProductsTrend: 0, activeProductsTrend: 0, lowStockProductsTrend: 0, outOfStockProductsTrend: 0,
    } } }, { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-products' } });
  }

  const detailMatch = url.pathname.match(/^\/api\/v1\/admin\/products\/([^/]+)\/?$/);
  if (detailMatch) {
    const productId = decodeURIComponent(detailMatch[1]);
    const detailRow = await env.DB.prepare(
      'SELECT payload FROM core_api_snapshots WHERE request_path = ?1 LIMIT 1',
    ).bind(`/api/v1/products/${productId}`).first<{ payload: string }>();
    let item: SnapshotProduct | null = null;
    if (detailRow?.payload) {
      try {
        const envelope = JSON.parse(detailRow.payload) as { data?: SnapshotProduct };
        if (envelope?.data && typeof envelope.data === 'object') item = envelope.data;
      } catch { item = null; }
    }
    item = item ?? items.find((candidate) => candidate.id === productId) ?? null;
    if (!item) {
      return Response.json(
        { success: false, error: { code: 'NOT_FOUND', message: 'Product not found' } },
        { status: 404, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-products' } },
      );
    }
    const updatedAt = toIsoTimestamp(item.sourceUpdatedAt);
    const variant = primaryVariant(item);
    const copy = storefrontCopyOf(item, overrides);
    return Response.json({ success: true, data: {
      id: item.id,
      name: copy.name,
      odooName: item.name,
      nameOverridden: copy.nameOverridden,
      description: copy.description,
      odooDescription: copy.odooDescription,
      descriptionOverridden: copy.descriptionOverridden,
      requiresShipping: item.requiresShipping,
      skuCode: variant?.skuCode ?? null,
      price: variant?.salePrice ?? item.price ?? null,
      stock: item.stock ?? 0,
      isActive: item.isActive ?? true,
      images: item.images ?? [],
      variants: item.variants ?? [],
      status: item.isActive === false ? 'DRAFT' : 'ACTIVE',
      productKind: item.productKind,
      createdAt: updatedAt,
      updatedAt,
    } }, { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-products' } });
  }

  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? 10) || 10));
  const search = url.searchParams.get('search')?.trim().toLowerCase();
  const productType = url.searchParams.get('productType')?.trim();

  let filtered = items;
  if (search) filtered = filtered.filter((item) => searchBlob(item, overrides).includes(search));
  if (productType && productType !== 'all') {
    filtered = filtered.filter((item) => item.productKind === productType);
  }

  const total = filtered.length;
  const start = (page - 1) * limit;
  const listItems = filtered.slice(start, start + limit).map((item) => {
    const variant = primaryVariant(item);
    const updatedAt = toIsoTimestamp(item.sourceUpdatedAt);
    const copy = storefrontCopyOf(item, overrides);
    return {
      id: item.id,
      name: copy.name,
      odooName: copy.odooName,
      nameOverridden: copy.nameOverridden,
      images: item.images ?? [],
      description: copy.description,
      odooDescription: copy.odooDescription,
      descriptionOverridden: copy.descriptionOverridden,
      skuCode: variant?.skuCode ?? null,
      price: variant?.salePrice ?? item.price ?? null,
      stock: item.stock ?? 0,
      isActive: item.isActive ?? true,
      variantsCount: item.variants?.length ?? 0,
      status: item.isActive === false ? 'DRAFT' : 'ACTIVE',
      productKind: item.productKind ?? null,
      requiresShipping: item.requiresShipping === true,
      createdAt: updatedAt,
      updatedAt,
    };
  });
  return Response.json({ success: true, data: {
    items: listItems, page, limit, total, totalPages: total === 0 ? 0 : Math.ceil(total / limit),
  } }, { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-products' } });
}

// What the storefront shows for one product: the admin's copy where the admin
// saved one, the synced copy otherwise, and which fields are overridden.
function storefrontCopyOf(item: SnapshotProduct, overrides: Awaited<ReturnType<typeof loadProductCopyOverrides>>) {
  const override = overrides.get(item.id);
  const overrideName = typeof override === 'object' ? override.name : null;
  const overrideDescription = typeof override === 'string' ? override : typeof override === 'object' ? override.description : null;
  return {
    name: overrideName || item.name,
    odooName: item.name,
    nameOverridden: !!overrideName,
    description: overrideDescription ?? item.description ?? null,
    odooDescription: item.description ?? null,
    descriptionOverridden: overrideDescription !== null,
  };
}

// Body: { description: string } or { name: string } — a non-empty string upserts
// that one field of the product's override row and leaves the other field as it
// was; an empty/absent one clears that field, and a row left with neither is
// deleted so the product falls back to the synced (Odoo) copy on the next read.
// Sync never writes this table, so admin copy survives every catalog refresh.
async function saveCopyOverride(env: ProductEnv, field: 'description' | 'name', productId: string, request: Request, admin: NativeSessionUser): Promise<Response> {
  const runtime = { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-products' } };
  const detailRow = await env.DB.prepare(
    'SELECT payload FROM core_api_snapshots WHERE request_path = ?1 LIMIT 1',
  ).bind(`/api/v1/products/${productId}`).first<{ payload: string }>();
  let exists = detailRow?.payload != null;
  if (!exists) {
    const items = await loadCatalogItems(env);
    exists = items.some((candidate) => candidate.id === productId);
  }
  if (!exists) {
    return Response.json(
      { success: false, error: { code: 'NOT_FOUND', message: 'Product not found in the deployed catalog' } },
      { status: 404, ...runtime },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json() as Record<string, unknown>;
  } catch {
    return Response.json(
      { success: false, error: { code: 'INVALID_JSON', message: 'Request body must be JSON' } },
      { status: 400, ...runtime },
    );
  }
  const raw = typeof body[field] === 'string' ? (body[field] as string).trim() : '';
  const maxLength = field === 'description' ? DESCRIPTION_MAX_LENGTH : NAME_MAX_LENGTH;
  if (raw.length > maxLength) {
    const label = field === 'description' ? 'Description' : 'Name';
    return Response.json(
      { success: false, error: { code: `${field.toUpperCase()}_TOO_LONG`, message: `${label} must be at most ${maxLength} characters` } },
      { status: 400, ...runtime },
    );
  }

  const updatedBy = admin.id ?? admin.email ?? null;
  const updatedAt = new Date().toISOString();

  if (raw.length === 0) {
    // Clear this field only; the other field of the row, if any, stays.
    await env.DB.prepare(`UPDATE native_product_copy_overrides SET ${field} = NULL WHERE product_id = ?1`).bind(productId).run();
    await env.DB.prepare('DELETE FROM native_product_copy_overrides WHERE product_id = ?1 AND description IS NULL AND name IS NULL').bind(productId).run();
  } else {
    // Only this field is written, both on insert and on conflict: a row that
    // already holds the other field keeps it.
    await env.DB.prepare(
      `INSERT INTO native_product_copy_overrides (product_id, ${field}, updated_by, updated_at)
       VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(product_id) DO UPDATE SET ${field} = excluded.${field}, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    ).bind(productId, raw, updatedBy, updatedAt).run();
  }

  // The response echoes what was saved next to the synced copy it replaces.
  // The row's other field is not reported here: the admin page refetches the
  // product after a save, and the detail DTO is where both fields are read.
  let synced: SnapshotProduct | null = null;
  if (detailRow?.payload) {
    try {
      const envelope = JSON.parse(detailRow.payload) as { data?: SnapshotProduct };
      synced = envelope?.data ?? null;
    } catch { synced = null; }
  }
  if (field === 'description') {
    return Response.json({ success: true, data: {
      productId,
      description: raw || synced?.description || null,
      descriptionOverridden: raw.length > 0,
      odooDescription: synced?.description ?? null,
    } }, runtime);
  }
  return Response.json({ success: true, data: {
    productId,
    name: raw || synced?.name || null,
    nameOverridden: raw.length > 0,
    odooName: synced?.name ?? null,
  } }, runtime);
}
