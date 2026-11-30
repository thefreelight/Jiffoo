import { resolveServerApiOrigin } from '@/lib/server-api-url';

/**
 * The store's automatic promotions, for a page that names prices. The page used to carry its own copy of
 * the sale prices; when the sale changed from 20% to 15% off, the copy stayed at the old numbers while the
 * title and the fine print moved — a page promising $16 for a card the checkout sells at $17. Prices are
 * read from the promotion the store runs now, and computed the way the checkout computes them (the same
 * rounding as the theme's sale display and the core's order creation).
 */

/** An automatic promotion, as far as a price needs to know it. */
export interface ActivePromotion {
  id: string;
  discountType: 'percent' | 'fixed';
  discountValue: number;
  /** Product ids the promotion covers; one that names none covers every product. */
  productIds: string[] | null;
  activeNow: boolean;
}

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 2000;
const cache: { expiresAt: number; promotions: ActivePromotion[] | null } = { expiresAt: 0, promotions: null };

function parsePromotion(raw: unknown): ActivePromotion | null {
  if (!raw || typeof raw !== 'object') return null;
  const row = raw as Record<string, unknown>;
  const value = typeof row.discountValue === 'number' && Number.isFinite(row.discountValue) ? row.discountValue : 0;
  if (typeof row.id !== 'string' || !row.id || value <= 0) return null;
  return {
    id: row.id,
    discountType: row.discountType === 'fixed' ? 'fixed' : 'percent',
    discountValue: value,
    productIds: Array.isArray(row.productIds) ? row.productIds.filter((id): id is string => typeof id === 'string') : null,
    activeNow: row.activeNow === true,
  };
}

/**
 * The promotions running right now, read on the server and cached for a minute. Null when they could not be
 * read: a page then shows list prices rather than a sale price it cannot vouch for.
 */
export async function getActivePromotions(options: { apiOrigin?: string } = {}): Promise<ActivePromotion[] | null> {
  if (cache.expiresAt > Date.now()) return cache.promotions;
  let promotions: ActivePromotion[] | null = null;
  try {
    const origin = (options.apiOrigin ?? (await resolveServerApiOrigin())).replace(/\/$/, '');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(`${origin}/api/v1/promotions/active`, { signal: controller.signal, cache: 'no-store', headers: { accept: 'application/json' } });
      if (response.ok) {
        const payload = (await response.json()) as { success?: boolean; data?: { items?: unknown[] } };
        if (payload?.success) promotions = (Array.isArray(payload.data?.items) ? payload.data.items : []).map(parsePromotion).filter((row): row is ActivePromotion => row !== null);
      }
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    promotions = null;
  }
  cache.expiresAt = Date.now() + CACHE_TTL_MS;
  cache.promotions = promotions;
  return promotions;
}

/** The promotion a product is under: the first active one that covers it (one that names no products covers all). */
export function promotionFor(promotions: ActivePromotion[] | null | undefined, productId: string | null | undefined): ActivePromotion | null {
  if (!promotions || !productId) return null;
  return promotions.find((promotion) => promotion.activeNow && (!promotion.productIds || promotion.productIds.includes(productId))) ?? null;
}

/** A unit's price under a promotion, to the cent, never below one cent. */
export function saleUnitPrice(promotion: ActivePromotion, unitPrice: number): number {
  const unit = Number.isFinite(unitPrice) && unitPrice > 0 ? unitPrice : 0;
  const perUnit = promotion.discountType === 'percent'
    ? Math.round(unit * promotion.discountValue) / 100
    : Math.min(promotion.discountValue, Math.max(unit - 0.01, 0));
  return Math.round(Math.max(unit - Math.min(perUnit, unit), 0.01) * 100) / 100;
}

/** Test seam: forget the cached promotions. */
export function resetActivePromotionsForTests(): void {
  cache.expiresAt = 0;
  cache.promotions = null;
}
