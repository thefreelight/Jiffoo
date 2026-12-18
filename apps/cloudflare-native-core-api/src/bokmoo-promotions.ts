import { claimState, promotionClaim, requiresClaim } from './promotion-claims';
import { type NativeAuthEnv } from './auth';
import { failure, success } from './checkout';

export interface BokmooPromotionsEnv extends NativeAuthEnv { DB: D1Database }

export interface PromotionRow {
  id: string;
  slug: string;
  name: string;
  status: string;
  starts_at: string;
  ends_at: string;
  discount_type: string;
  discount_value: number;
  product_ids_json: string | null;
  per_user_limit: number;
  banner_json: string | null;
  rules_url: string | null;
  created_at: string;
  updated_at: string;
  /** Rows written before templates existed are drawn by the plain announcement bar. */
  banner_template?: string | null;
}

/**
 * The template that draws a promotion's banner on the storefront. `default` is the plain announcement bar;
 * `campaign` is the bar with a badge, the offer in gold, the window and a countdown.
 */
export type PromotionBannerTemplate = 'default' | 'campaign';

/**
 * The words of a banner in one language. `title` and `body` feed the plain announcement bar; the others
 * the campaign bar, each optional: what is missing is left out, or taken from the promotion itself.
 */
export interface PromotionBannerCopy {
  title: string;
  body: string;
  badge?: string;
  subject?: string;
  lead?: string;
  highlight?: string;
  note?: string;
  cta?: string;
}

export function promotionBannerTemplate(value: unknown): PromotionBannerTemplate {
  return value === 'campaign' ? 'campaign' : 'default';
}

function readJson<T>(text: string | null | undefined): T | null {
  if (!text) return null;
  try { return JSON.parse(text) as T; } catch { return null; }
}

export function publicPromotion(row: PromotionRow, locale: string, now = new Date().toISOString()) {
  const banner: Record<string, PromotionBannerCopy> = readJson<Record<string, PromotionBannerCopy>>(row.banner_json) ?? {};
  const productIds = readJson<string[]>(row.product_ids_json);
  const localized = banner[locale] ?? banner['en'] ?? Object.values(banner)[0] ?? null;
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    discountType: row.discount_type,
    discountValue: row.discount_value,
    productIds,
    perUserLimit: row.per_user_limit,
    requiresClaim: requiresClaim(row),
    banner: localized,
    bannerTemplate: promotionBannerTemplate(row.banner_template),
    rulesUrl: row.rules_url,
    activeNow: row.status === 'active' && row.starts_at <= now && row.ends_at >= now,
  };
}

// Managing promotions — creating, editing, listing them — is not done here.
// It is the promotions plugin's job (jiffoo-extensions-official, plugins/promotions); the core only keeps
// what the storefront and checkout read: the table, the public list of active promotions, and the
// discount a promotion yields for a cart. The row and banner shapes above are the contract between
// the two, so the plugin writes rows the core can read.

// Storefront browsers (bokmoo.com) read the active-promotion list directly;
// every other consumer is native or server-proxied, so the CORS surface
// stays scoped to this one public GET.
const PROMO_CORS_ORIGINS = new Set(['https://bokmoo.com', 'https://www.bokmoo.com']);

function promotionCorsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('origin')?.trim() ?? '';
  if (!PROMO_CORS_ORIGINS.has(origin)) return {};
  return { 'Access-Control-Allow-Origin': origin, 'Access-Control-Max-Age': '86400', Vary: 'Origin' };
}

export async function tryNativeBokmooPromotions(request: Request, env: BokmooPromotionsEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const claim = path.match(/^\/api\/v1\/promotions\/([a-zA-Z0-9_-]+)\/claim$/);
  if (claim) return promotionClaim(request, env, claim[1]);
  // Admin routes under
  // /api/v1/admin/promotions belong to the promotions plugin; returning null lets the
  // request go on to the plugin modules.
  if (path !== '/api/v1/promotions/active') return null;

  const cors = promotionCorsHeaders(request);
  if (request.method === 'OPTIONS') {
    if (!cors['Access-Control-Allow-Origin']) return failure(403, 'FORBIDDEN_ORIGIN', 'Origin not allowed');
    return new Response(null, {
      status: 204,
      headers: {
        ...cors,
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'content-type',
      },
    });
  }
  if (request.method !== 'GET') return failure(405, 'METHOD_NOT_ALLOWED', 'GET only');
  const locale = (url.searchParams.get('locale') ?? 'en').slice(0, 12);
  const now = new Date().toISOString();
  const result = await env.DB.prepare(
    `SELECT * FROM native_promotions WHERE status = 'active' AND starts_at <= ?1 AND ends_at >= ?1
     ORDER BY starts_at ASC`,
  ).bind(now).all<PromotionRow>();
  // Older clients treat every returned promotion as unconditional.
  const includeOffers = url.searchParams.get('includeOffers') === '1';
  const response = success({ items: (result.results ?? []).filter(row => includeOffers || !requiresClaim(row)).map((row) => publicPromotion(row, locale, now)) });
  if (!Object.keys(cors).length) return response;
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(cors)) headers.set(key, value);
  return new Response(response.body, { status: response.status, headers });
}

export interface ResolvedPromotion {
  row: PromotionRow;
  /** Best-for-this-cart total discount in dollars. */
  discountAmount: number;
}

/**
 * Pick the single active promotion that yields the largest discount for
 * this cart. Per-user limits skip (not fail) the promotion; the caller
 * applies the discount on the item unit price so the Stripe charge, the
 * order record and the apps always agree.
 */
export async function resolveActivePromotion(
  env: BokmooPromotionsEnv,
  productIds: string[],
  quantities: Map<string, number>,
  salePrices: Map<string, number>,
  userId: string,
  now = new Date().toISOString(),
): Promise<ResolvedPromotion | null> {
  const active = await env.DB.prepare(
    `SELECT * FROM native_promotions WHERE status = 'active' AND starts_at <= ?1 AND ends_at >= ?1`,
  ).bind(now).all<PromotionRow>();
  let best: ResolvedPromotion | null = null;
  for (const row of active.results ?? []) {
    let covered: string[] | null = null;
    if (row.product_ids_json) {
      try { covered = JSON.parse(row.product_ids_json) as string[]; } catch { covered = null; }
    }
    let discount = 0;
    for (const productId of productIds) {
      if (covered && !covered.includes(productId)) continue;
      const quantity = quantities.get(productId) ?? 0;
      const salePrice = salePrices.get(productId) ?? 0;
      const perUnit = row.discount_type === 'percent'
        ? Math.round(salePrice * row.discount_value) / 100
        : Math.min(row.discount_value, Math.max(salePrice - 0.01, 0));
      discount += Math.min(perUnit, salePrice) * quantity;
    }
    discount = Math.round(discount * 100) / 100;
    if (discount <= 0) continue;
    if (requiresClaim(row) && await claimState(env, row.id, userId) !== 'claimed') continue;
    if (row.per_user_limit > 0) {
      const usage = await env.DB.prepare(
        'SELECT COUNT(*) AS n FROM native_order_metadata WHERE user_id = ?1 AND promotion_id = ?2',
      ).bind(userId, row.id).first<{ n: number }>();
      if ((usage?.n ?? 0) >= row.per_user_limit) continue;
    }
    if (!best || discount > best.discountAmount) best = { row, discountAmount: discount };
  }
  return best;
}
