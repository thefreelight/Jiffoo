interface CopyEnv {
  DB: D1Database;
}

// Storefront copy overrides live in their own table, deliberately outside the
// Odoo catalog sync: sync keeps refreshing core_api_snapshots, and these rows
// win at read time so operators edit copy in the Jiffoo admin (the shared Odoo
// backend serves several B-ends and must not become a per-store copy editor).
//
// A row carries whichever the operator saved: a name, a description, or both.
// The name is what the storefront calls the product; the slug is not overridden,
// because it is the product's address and the synced catalog keeps owning it.

/** The storefront copy an operator saved for one product. A field left out is not overridden. */
export interface ProductCopyOverride {
  name?: string | null;
  description?: string | null;
}

/**
 * Overrides by product id. A bare string is a description-only override, which is
 * what the function accepted before names could be overridden; callers that
 * build the map themselves need no change.
 */
export type ProductCopyOverrides = Map<string, string | ProductCopyOverride>;

export function productCopyPathKind(pathname: string): 'list' | 'detail' | null {
  if (pathname === '/api/v1/products') return 'list';
  if (/^\/api\/v1\/products\/[^/]+$/.test(pathname)) return 'detail';
  return null;
}

export async function loadProductCopyOverrides(db: CopyEnv['DB']): Promise<ProductCopyOverrides> {
  const { results } = await db.prepare('SELECT product_id, description, name FROM native_product_copy_overrides').all<{
    product_id: string;
    description: string | null;
    name: string | null;
  }>();
  const overrides: ProductCopyOverrides = new Map();
  for (const row of results ?? []) {
    overrides.set(row.product_id, { name: row.name ?? null, description: row.description ?? null });
  }
  return overrides;
}

// Rewrites a snapshot payload ({"success":true,"data":...}) so overridden
// products carry the admin copy in `name` and/or `description`. Products
// without an override go through `localizeItem` when one is given (locale
// follow). Malformed payloads pass through untouched — snapshot serving must
// stay fail-open.
export function applyProductCopyOverrides(
  payload: string,
  overrides: ProductCopyOverrides,
  localizeItem?: (item: unknown) => unknown,
): string {
  if (overrides.size === 0 && !localizeItem) return payload;
  let envelope: { success?: boolean; data?: unknown };
  try {
    envelope = JSON.parse(payload) as { success?: boolean; data?: unknown };
  } catch {
    return payload;
  }
  // An admin override always wins over locale follow: the operator wrote
  // that copy on purpose for the product.
  const rewrite = (item: unknown): unknown => {
    const overridden = applyToProduct(item, overrides);
    return overridden === item && localizeItem ? localizeItem(item) : overridden;
  };
  const data = envelope?.data;
  if (Array.isArray(data)) {
    envelope.data = data.map(rewrite);
    return JSON.stringify(envelope);
  }
  const items = (data as { items?: unknown[] } | null)?.items;
  if (Array.isArray(items)) {
    envelope.data = { ...(data as Record<string, unknown>), items: items.map(rewrite) };
    return JSON.stringify(envelope);
  }
  envelope.data = rewrite(data);
  return JSON.stringify(envelope);
}

function applyToProduct(item: unknown, overrides: ProductCopyOverrides): unknown {
  if (!item || typeof item !== 'object') return item;
  const product = item as { id?: string; description?: string | null; name?: string | null };
  const override = product.id ? overrides.get(product.id) : undefined;
  if (override === undefined) return item;
  // A row that carries neither field overrides nothing (the admin route deletes
  // such rows; this keeps a stale one from blanking the synced copy).
  const description = typeof override === 'string' ? override : override.description;
  const name = typeof override === 'string' ? undefined : override.name;
  if (!description && !name) return item;
  return {
    ...product,
    ...(description ? { description } : {}),
    ...(name ? { name } : {}),
  };
}
