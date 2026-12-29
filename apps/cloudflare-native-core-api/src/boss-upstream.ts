import type { NativeAuthEnv } from './auth';

/**
 * BOSS upstream integration (qwesim BOSS platform).
 *
 * Pulls the sellable eSIM package catalog from the BOSS OpenAPI and
 * materializes it into the D1 catalog snapshots that the storefront theme
 * reads (type=esim list queries + per-product detail + the bare catalog
 * list used for search/fallback). Order/status client helpers live here
 * too so the fulfillment hook can call BOSS from the same module later.
 *
 * The API key is deployment-injected (env.BOSS_API_KEY, wrangler secret)
 * and never leaves the server. Data facts carried per SKU (price, stock,
 * odooId, defaultCode) come straight from BOSS; destination coverage and
 * validity/data are derived from the BOSS SKU code (APAC-3GB-15D …).
 */

type BossEnv = NativeAuthEnv & { DB: D1Database; BOSS_API_KEY?: string; BOSS_BASE_URL?: string };

/** What a call to the platform needs on its own: no store database is read or written on the way. */
type BossCallEnv = NativeAuthEnv & { BOSS_API_KEY?: string; BOSS_BASE_URL?: string };

/**
 * A refusal from the platform, carrying the code it answered so a caller can
 * tell "not found" from "try again" from "cannot be read". It is still an
 * Error: callers that only log the message need no change.
 */
export class BossRequestError extends Error {
  constructor(
    message: string,
    /** The platform's own result code (`10404` …); null when it answered no usable body. */
    readonly resultCode: string | null,
    /** The HTTP status the platform answered with. */
    readonly httpStatus: number,
  ) {
    super(message);
    this.name = 'BossRequestError';
  }
}

/**
 * Platform base URL. The BOSS platform migrated boss.qwesim.com ->
 * iot.qwesim.com (2026-11-19); override via BOSS_BASE_URL if it moves
 * again.
 */
const BOSS_DEFAULT_BASE_URL = 'https://iot.qwesim.com';

function bossBaseUrl(env: BossCallEnv): string {
  const configured = env.BOSS_BASE_URL?.trim();
  return configured || BOSS_DEFAULT_BASE_URL;
}
const STATE_KEY = 'boss';
const AUTO_SYNC_INTERVAL_MS = 5 * 60 * 1000;
const LIST_PATH = '/api/v1/products';
/** BOSS catalog v3 prices in USD (Odoo switched from CNY in the iot
 *  migration); USD orders settle on Stripe, epay converts to CNY 1:7.2. */
const CURRENCY = 'USD';

/** Region prefix -> destination ISO codes (route matcher coverage facts). */
const REGION_DESTINATIONS: Record<string, string[]> = {
  HKMO: ['HK', 'MO'],
  SEA: ['TH', 'VN', 'MY', 'PH', 'ID', 'SG'],
  JK: ['JP', 'KR'],
  APAC: ['JP', 'KR', 'HK', 'MO', 'TW', 'TH', 'SG', 'MY', 'PH', 'ID', 'VN'],
  EU: ['FR', 'DE', 'IT', 'ES', 'GB', 'NL', 'BE', 'AT', 'PT', 'IE', 'GR', 'SE', 'DK', 'FI', 'NO', 'PL', 'CZ', 'HU', 'CH', 'PT'],
  US: ['US'],
  AU: ['AU', 'NZ'],
  GLOBAL: ['JP', 'KR', 'SG', 'HK', 'MO', 'TH', 'MY', 'PH', 'ID', 'VN', 'US', 'GB', 'FR', 'DE', 'IT', 'ES', 'AE', 'AU', 'NZ', 'CA'],
  JP: ['JP'],
  KR: ['KR'],
  TH: ['TH'],
  SG: ['SG'],
  UK: ['GB'],
  // Mainland China (roaming egress) and Greater China (大陆+港澳台),
  // onboarded 2026-11-20 — Dashi areaId 157 / packageId 907.
  CN: ['CN'],
  GC: ['CN', 'HK', 'MO', 'TW'],
};

/** SKU prefixes that are physical goods, accessories, or test SKUs. */
const EXCLUDED_PREFIXES = new Set([
  'DELIVERY', 'WHITE', 'SIM-PIN', 'OUTER', 'STORAGE', 'BOKMOO', 'E2E',
]);

interface BossPackage {
  odooId: number;
  odooTemplateId?: number;
  odooWriteDate?: string;
  name: string;
  defaultCode: string;
  listPrice: number;
  standardPrice?: number;
  qtyAvailable: number;
  whetherActive: boolean;
  upstreamPackageId?: number | string | null;
}

interface State {
  product_ids_json: string;
  last_synced_at: string | null;
}

function isDigitalEsimPackage(pkg: BossPackage): boolean {
  if (!pkg.whetherActive) return false;
  if (typeof pkg.listPrice !== 'number' || pkg.listPrice <= 0) return false;
  const code = pkg.defaultCode || '';
  if (EXCLUDED_PREFIXES.has(code.split('-')[0])) return false;
  return /\d+GB/.test(code) && /\d+D$/.test(code);
}

function parseValidityDays(code: string): number | null {
  const match = code.match(/-(\d+)D$/);
  return match ? Number.parseInt(match[1], 10) || null : null;
}

function parseDataGb(code: string): number | null {
  const match = code.match(/(\d+)GB/);
  return match ? Number.parseInt(match[1], 10) || null : null;
}

// Verified BOKMOO single-destination markets on Dashi area 168. An isolated
// LOC-AU plan must not inherit the legacy AU (Australia + New Zealand) bundle.
const LOCAL_MARKETS = new Set([
  'AL', 'AM', 'AR', 'AT', 'AU', 'AZ', 'BA', 'BD', 'BE', 'BG', 'BO', 'CH',
  'CR', 'CY', 'CZ', 'DE', 'DK', 'DZ', 'EE', 'EG', 'ES', 'FI', 'FR', 'GE',
  'GF', 'GG', 'GH', 'GP', 'GR', 'HK', 'HR', 'HU', 'ID', 'IE', 'IL', 'IS',
  'IT', 'JE', 'JO', 'KG', 'KH', 'KW', 'KZ', 'LI', 'LK', 'LT', 'LU', 'LV',
  'MD', 'ME', 'MO', 'MT', 'MY', 'NG', 'NL', 'NO', 'NZ', 'OM', 'PH', 'PK',
  'PL', 'PT', 'QA', 'RE', 'RO', 'RS', 'SE', 'SI', 'SK', 'TJ', 'TW', 'UY',
  'UZ', 'VE', 'VN',
]);

function destinationsFor(code: string): string[] | undefined {
  const local = /^LOC-([A-Z]{2})-[1-9]\d*GB-[1-9]\d*D$/.exec(code);
  if (local && LOCAL_MARKETS.has(local[1])) return [local[1]];
  const prefix = code.split('-')[0];
  return Object.hasOwn(REGION_DESTINATIONS, prefix) ? REGION_DESTINATIONS[prefix] : undefined;
}

// Odoo product names historically embed the SKU as a "[CODE] " prefix;
// that is an internal reference, not customer-facing copy. Strip it at
// materialization so storefront names stay clean even if a future Odoo
// product reintroduces the prefix.
function bossDisplayName(defaultCode: string, name: string): string {
  const prefix = `[${defaultCode}]`;
  const trimmed = name.startsWith(prefix) ? name.slice(prefix.length).trim() : name;
  return trimmed || name;
}

export interface BossShopProduct {
  id: string;
  name: string;
  slug: string;
  description: string;
  productKind: string;
  requiresShipping: boolean;
  stock: number;
  price: number;
  currency: string;
  isActive: boolean;
  sourceUpdatedAt: string;
  images: string[];
  typeData: {
    provider: string;
    esim: {
      bossOdooId: number;
      defaultCode: string;
      destinations?: string[];
      validityDays?: number;
      data?: { type?: string; gb?: number };
      hotspot?: boolean;
      activation?: string;
      autoProvision?: boolean;
      upstreamPackageId?: number | string | null;
    };
  };
  variants: Array<{
    id: string;
    name: string;
    skuCode: string;
    salePrice: number;
    baseStock: number;
    isActive: boolean;
    attributes: { provider: string; esim: BossShopProduct['typeData']['esim'] };
  }>;
}

export function bossPackageToShopProduct(pkg: BossPackage): BossShopProduct | null {
  if (!isDigitalEsimPackage(pkg)) return null;
  const destinations = destinationsFor(pkg.defaultCode);
  if (!destinations) return null;
  const validityDays = parseValidityDays(pkg.defaultCode);
  const gb = parseDataGb(pkg.defaultCode);
  const esim = {
    bossOdooId: pkg.odooId,
    defaultCode: pkg.defaultCode,
    destinations,
    ...(validityDays ? { validityDays } : {}),
    data: { type: 'data', ...(gb ? { gb } : {}) },
    autoProvision: pkg.upstreamPackageId != null,
    ...(pkg.upstreamPackageId != null ? { upstreamPackageId: pkg.upstreamPackageId } : {}),
  };
  const updatedAt = pkg.odooWriteDate || new Date().toISOString().replace('T', ' ').slice(0, 19);
  const displayName = bossDisplayName(pkg.defaultCode, pkg.name);
  return {
    id: `boss-${pkg.defaultCode}`,
    name: displayName,
    slug: pkg.defaultCode.toLowerCase(),
    // Customer-facing copy only. This used to append an English sentence and
    // name the upstream vendor and ERP ("BOSS 上游直供，Odoo 实时价格与库存"),
    // which is internal plumbing and read as mixed-language on zh cards.
    description: `${displayName}。下单后即时发放，首次联网生效。`,
    productKind: 'digital',
    requiresShipping: false,
    stock: Math.floor(pkg.qtyAvailable),
    price: pkg.listPrice,
    currency: CURRENCY,
    isActive: true,
    sourceUpdatedAt: updatedAt,
    images: [],
    typeData: { provider: 'boss', esim },
    variants: [
      {
        id: `boss-${pkg.defaultCode}-v1`,
        name: displayName,
        skuCode: pkg.defaultCode,
        salePrice: pkg.listPrice,
        baseStock: Math.floor(pkg.qtyAvailable),
        isActive: true,
        attributes: { provider: 'boss', esim },
      },
    ],
  };
}

async function bossRequest(env: BossCallEnv, path: string, init?: RequestInit): Promise<unknown> {
  const apiKey = env.BOSS_API_KEY;
  if (!apiKey) throw new Error('BOSS_API_KEY is not configured');
  const response = await fetch(`${bossBaseUrl(env)}${path}`, {
    ...init,
    headers: {
      'X-API-KEY': apiKey,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  if (!response.ok) throw new BossRequestError(`BOSS ${path} failed: HTTP ${response.status}`, null, response.status);
  const payload = (await response.json()) as { resultCode?: string; resultMsg?: string; data?: unknown };
  if (payload.resultCode !== '10000') {
    throw new BossRequestError(
      `BOSS ${path} business error ${payload.resultCode}: ${payload.resultMsg || 'unknown'}`,
      typeof payload.resultCode === 'string' ? payload.resultCode : null,
      response.status,
    );
  }
  return payload.data;
}

export interface BossEsimAsset {
  /** The platform's card number. Every platform call is keyed by it. */
  iccid: string;
  /** The ICCID written in the eSIM profile — the one a device reads back (89…). Null on cards the platform holds no real ICCID for. */
  realIccid?: string | null;
  /** The IMSI the eSIM is using. */
  imsi?: string | null;
  userId?: string;
  status?: string;
  /** Currently installed package name (v4: single string, not a list). */
  currentPackage?: string;
  label?: string;
  sourceOrderNo?: string;
  /** Every plan on the eSIM together, in megabytes, as the platform reports it. */
  quotaTotalMb?: number | null;
  /** Used of that, in megabytes. */
  quotaUsedMb?: number | null;
  /** When the plan in use runs out; null before the eSIM's first use. */
  quotaExpiresAt?: string | null;
  /** Whether the eSIM is in service: NOT_ACTIVATED (never used yet), ACTIVE, EXHAUSTED (used up, paused), EXPIRED (paused). */
  quotaState?: 'NOT_ACTIVATED' | 'ACTIVE' | 'EXHAUSTED' | 'EXPIRED' | null;
}

/**
 * The eSIM assets the platform holds for a customer, with each one's quota.
 * Throws when the platform cannot be read — a caller that must not mistake
 * an unreadable platform for a customer without eSIMs reads through this.
 */
export async function readBossEsimAssets(env: BossEnv, userId: string): Promise<BossEsimAsset[]> {
  const data = await bossRequest(env, `/bs/openapi/my-esims?userId=${encodeURIComponent(userId)}`) as BossEsimAsset[] | { items?: BossEsimAsset[] };
  if (Array.isArray(data)) return data;
  if (data && Array.isArray((data as { items?: BossEsimAsset[] }).items)) {
    return (data as { items: BossEsimAsset[] }).items;
  }
  return [];
}

/** One plan on an eSIM, as the platform's package list reports it. */
export interface BossSimPackage {
  /** What a switch is keyed by. */
  packageId: string;
  /** The order the plan came from; a switch may be keyed by it instead. */
  orderNo?: string;
  productName?: string;
  sku?: string;
  region?: { code?: string; name?: string; coverage?: string; countries?: string[] };
  quotaMb?: number | null;
  usedMb?: number | null;
  remainingMb?: number | null;
  percent?: number | null;
  validityDays?: number | null;
  /** Whether the plan's validity has started to run. A queued plan's has not. */
  started?: boolean;
  validityRemainingSeconds?: number | null;
  expiresAt?: string | null;
  /** ACTIVE (in use; at most one), PENDING (queued), PAUSED (switched away; its validity keeps running), EXHAUSTED, EXPIRED. */
  state?: 'ACTIVE' | 'PENDING' | 'PAUSED' | 'EXHAUSTED' | 'EXPIRED';
  statusText?: string;
  activated?: boolean;
  /** 0 for the plan in use, 1, 2, 3 … for the queued and paused ones, null once ended. */
  queuePosition?: number | null;
  purchasedAt?: string;
  startedAt?: string | null;
  endedAt?: string | null;
  /** Whether a switch may name this plan. */
  canSwitch?: boolean;
  switchHint?: string;
}

/** Every plan one eSIM carries, and the card as a whole. */
export interface BossSimPackages {
  found?: boolean;
  iccid: string;
  realIccid?: string | null;
  imsi?: string | null;
  userId?: string;
  card?: Record<string, unknown>;
  packages?: BossSimPackage[];
  switch?: { supported?: boolean; takesEffect?: string; needReregister?: boolean; note?: string };
}

/** The answer to a switch: the same picture as the package list, plus what the switch did. */
export interface BossSimPackageSwitch extends BossSimPackages {
  /** OK = switched; NO_CHANGE = the plan was already in use. Both are successes. */
  code?: string;
  changed?: boolean;
  message?: string;
  fromPackageName?: string | null;
  toPackageName?: string | null;
}

/**
 * Every plan the platform holds for one of a customer's eSIMs, each with its
 * own quota, validity and state. The platform answers only for cards it
 * holds under `userId`; another customer's card is answered as not found
 * (10404). Throws `BossRequestError` when the platform refuses or cannot be read.
 */
export async function fetchBossSimPackages(env: BossCallEnv, iccid: string, userId: string): Promise<BossSimPackages> {
  return (await bossRequest(
    env,
    `/bs/openapi/sim/packages?iccid=${encodeURIComponent(iccid)}&userId=${encodeURIComponent(userId)}`,
  )) as BossSimPackages;
}

/**
 * Make another plan on a customer's eSIM the one in use. Safe to repeat: naming
 * the plan already in use is answered as a success that changed nothing.
 * Throws `BossRequestError` with the platform's code when it refuses — 10404
 * (not this customer's card, or no such plan), 20015 (the plan is used up or
 * expired), 20014 (the platform is settling the card's usage; nothing was
 * switched, and the same request may be sent again).
 */
export async function switchBossSimPackage(
  env: BossCallEnv,
  input: { iccid: string; userId: string; packageId?: string; orderNo?: string },
): Promise<BossSimPackageSwitch> {
  return (await bossRequest(env, '/bs/openapi/sim/switch-package', {
    method: 'POST',
    body: JSON.stringify(input),
  })) as BossSimPackageSwitch;
}

/**
 * Fetch the eSIM assets BOSS holds for a customer (by account email).
 * Degrades to an empty library when BOSS has not provisioned the
 * my-esims endpoint yet or the customer has no assets.
 */
export async function fetchBossEsimAssets(env: BossEnv, userId: string): Promise<BossEsimAsset[]> {
  try {
    return await readBossEsimAssets(env, userId);
  } catch (error) {
    // Not-ready endpoint or unknown customer: an empty library is the
    // correct storefront answer (checkout falls back to "new eSIM").
    console.warn('[BOSS] my-esims unavailable:', error instanceof Error ? error.message : String(error));
    return [];
  }
}

/** First-install credentials of a SIM, as held by the BOSS SIM inventory. */
export interface BossSimInstallCode {
  iccid: string;
  activationCode?: string;
  smdpAddress?: string;
  matchingId?: string;
  qrCodeUrl?: string;
  [key: string]: unknown;
}

/**
 * Fetch the first-install code of a SIM the mall holds no record of.
 *
 * BOSS only returns activationCode/smdpAddress/matchingId when it issues a
 * fresh profile; top-ups (addPackage on a pinned ICCID) answer DONE with the
 * ICCID alone. This reads the code back out of the SIM inventory through the
 * proposed downstream contract:
 *
 *   GET /bs/openapi/sim/install-code?iccid=<iccid>&userId=<mall user id>
 *   → { resultCode: "10000", data: { iccid, activationCode, smdpAddress, matchingId } }
 *
 * `userId` lets BOSS refuse the lookup when the SIM is not assigned to that
 * buyer. Any failure — endpoint not shipped, key not authorized for it, SIM
 * not the buyer's — resolves to null so callers treat it as "no code".
 */
export async function fetchBossSimInstallCode(env: BossEnv, iccid: string, userId: string): Promise<BossSimInstallCode | null> {
  try {
    const data = await bossRequest(
      env,
      `/bs/openapi/sim/install-code?iccid=${encodeURIComponent(iccid)}&userId=${encodeURIComponent(userId)}`,
    ) as BossSimInstallCode;
    return typeof data?.iccid === 'string' && data.iccid.trim() ? data : null;
  } catch (error) {
    console.warn('[BOSS] sim install-code unavailable:', error instanceof Error ? error.message : String(error));
    return null;
  }
}

export async function fetchBossPackages(env: BossEnv): Promise<BossPackage[]> {
  const data = (await bossRequest(env, '/bs/openapi/packages')) as BossPackage[];
  return Array.isArray(data) ? data : [];
}

export async function createBossOrder(
  env: BossEnv,
  input: {
    productOdooId: number;
    quantity: number;
    customerName: string;
    iccid?: string;
    userId?: string;
    remark?: string;
    /**
     * Our own reference of the order, unique for the key (at most 128
     * characters). A submit that repeats a value is answered with the order
     * the first submit placed, and nothing is ordered or charged twice — so a
     * retry after a lost answer carries the same value.
     */
    clientOrderRef?: string;
  },
): Promise<{
  orderNo: string;
  odooOrderName: string;
  odooInvoiceId?: number;
  productName: string;
  quantity: number;
  amount: number;
  status: string;
  upstreamStatus?: string;
  upstreamMsg?: string;
  /** True when the platform answered with the order an earlier submit of the same reference had already placed. */
  replayed?: boolean;
}> {
  return (await bossRequest(env, '/bs/openapi/order/create', {
    method: 'POST',
    body: JSON.stringify(input),
  })) as never;
}

export async function getBossOrderStatus(env: BossEnv, orderNo: string): Promise<{ found: boolean } & Record<string, unknown>> {
  return (await bossRequest(env, `/bs/openapi/order/status?orderNo=${encodeURIComponent(orderNo)}`)) as never;
}

function snapshotStatement(env: BossEnv, path: string, body: string) {
  return env.DB.prepare(
    `INSERT INTO core_api_snapshots
      (cache_key, request_path, payload, status_code, content_type, source_updated_at, refreshed_at)
     VALUES (?1, ?2, ?3, 200, 'application/json; charset=utf-8', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, status_code = excluded.status_code,
       content_type = excluded.content_type, source_updated_at = excluded.source_updated_at, refreshed_at = CURRENT_TIMESTAMP`,
  ).bind(`core:snapshot:${path}`, path, body);
}

/** Every storefront locale the eSIM theme serves (the header menu offers exactly these). */
export const STOREFRONT_LOCALES = ['en', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'fr', 'de'];

/** Query variants the storefront theme sends for type=esim listings. */
const ESIM_QUERY_VARIANTS: Array<{ limit: number; locales: string[] }> = [
  { limit: 50, locales: STOREFRONT_LOCALES },
  { limit: 12, locales: STOREFRONT_LOCALES },
];

const ESIM_SAMPLE_IDS = [
  'esim-asia-20g-30d', 'esim-jp-10g-7d', 'esim-kr-10g-7d',
  'esim-sg-10g-7d', 'esim-hk-10g-7d', 'esim-global-50g-90d',
];

/**
 * Delivery sentence per storefront locale. The catalog name is Chinese data
 * from Odoo, so it is not prefixed here: a Chinese name followed by a
 * translated sentence read as mixed-language copy on every non-Chinese page.
 * The storefront titles the plan from the SKU instead. zh-Hans keeps the
 * seeded description (it is already Simplified Chinese); zh-Hant gets the
 * Traditional sentence without the Simplified name; an unrecognized locale
 * reads English.
 */
const DELIVERY_NOTE: Record<string, string> = {
  'zh-Hant': '下單後即時發放，首次連網生效。',
  en: 'Delivered right after purchase — activates on first connection.',
  ja: 'ご注文後すぐに発行され、初めて接続したときに有効化されます。',
  ko: '결제 후 즉시 발급되며, 첫 연결 시 활성화돼요.',
  fr: 'Livré immédiatement après l’achat — s’active dès la première connexion.',
  de: 'Sofort nach dem Kauf zugestellt — wird bei der ersten Verbindung aktiviert.',
};

function deliveryNote(locale: string | undefined): string | null {
  const tag = (locale || '').trim();
  if (tag === 'zh-Hant' || /^zh-(Hant|TW|HK)(?:-|$)/i.test(tag)) return DELIVERY_NOTE['zh-Hant'];
  if (tag.toLowerCase().startsWith('zh')) return null;
  const primary = tag.toLowerCase().split(/[-_]/)[0] || 'en';
  return DELIVERY_NOTE[tag] ?? DELIVERY_NOTE[primary] ?? DELIVERY_NOTE.en;
}

export function localizedItem(product: BossShopProduct, locale: string): BossShopProduct {
  // Catalog names come from Odoo as-is. The description is ours, so it
  // follows the storefront language.
  const note = deliveryNote(locale);
  if (note === null) return product;
  return {
    ...product,
    description: note,
    variants: product.variants.map((variant) => ({ ...variant })),
  };
}

/**
 * Read-time counterpart of `localizedItem` for served snapshots. Product
 * detail is stored once under its queryless canonical path, so a request
 * carrying `?locale=` would otherwise fall back to the seeded Chinese copy
 * on every non-Chinese page. Only BOSS eSIM plans are rewritten; anything
 * else (other products, malformed items) passes through untouched.
 */
export function localizeBossProduct(item: unknown, locale: string | undefined): unknown {
  if (!item || typeof item !== 'object') return item;
  const product = item as Partial<BossShopProduct>;
  if (typeof product.id !== 'string' || !product.id.startsWith('boss-')) return item;
  const defaultCode = product.typeData?.esim?.defaultCode;
  if (typeof defaultCode !== 'string' || !defaultCode) return item;
  const note = deliveryNote(locale);
  if (note === null) return item;
  return { ...product, description: note };
}

export async function syncBossCatalog(env: BossEnv): Promise<{ packages: number; published: number }> {
  const packages = await fetchBossPackages(env);
  const products: BossShopProduct[] = [];
  const seenCodes = new Set<string>();
  for (const pkg of packages) {
    const product = bossPackageToShopProduct(pkg);
    if (!product || seenCodes.has(product.id)) continue;
    seenCodes.add(product.id);
    products.push(product);
  }
  if (products.length === 0) throw new Error('BOSS catalog sync produced no sellable eSIM packages');

  const statements: D1PreparedStatement[] = [];

  // 1. Per-product detail snapshots (queryless canonical path).
  for (const product of products) {
    statements.push(snapshotStatement(
      env,
      `/api/v1/products/${product.id}`,
      JSON.stringify({ success: true, data: product }),
    ));
  }

  // 2. Remove stale sample-plan detail rows superseded by BOSS SKUs.
  for (const id of ESIM_SAMPLE_IDS) {
    statements.push(env.DB.prepare(
      'DELETE FROM core_api_snapshots WHERE cache_key = ?1',
    ).bind(`core:snapshot:/api/v1/products/${id}`));
  }

  // 3. Rebuild type=esim list query snapshots for every storefront variant.
  const sorted = [...products].sort((a, b) => a.price - b.price || a.id.localeCompare(b.id));
  for (const variant of ESIM_QUERY_VARIANTS) {
    for (const locale of variant.locales) {
      const totalPages = Math.max(1, Math.ceil(sorted.length / variant.limit));
      for (let page = 1; page <= totalPages; page += 1) {
        const items = sorted.slice((page - 1) * variant.limit, page * variant.limit)
          .map((product) => localizedItem(product, locale));
        const path = `/api/v1/products?page=${page}&limit=${variant.limit}&locale=${locale}&type=esim`;
        statements.push(snapshotStatement(
          env,
          path,
          JSON.stringify({ success: true, data: { items, page, limit: variant.limit, total: sorted.length } }),
        ));
      }
    }
  }

  // 4. Merge into the bare catalog list (search/fallback source of truth):
  //    keep non-BOSS items (bokmoo physical cards), drop old BOSS/sample rows.
  const bare = await env.DB.prepare(
    'SELECT payload FROM core_api_snapshots WHERE cache_key = ?1',
  ).bind(`core:snapshot:${LIST_PATH}`).first<{ payload: string }>();
  let existing: Array<Record<string, unknown>> = [];
  if (bare?.payload) {
    try {
      const parsed = JSON.parse(bare.payload) as { data?: { items?: Array<Record<string, unknown>> } };
      existing = parsed?.data?.items || [];
    } catch {
      existing = [];
    }
  }
  const kept = existing.filter((item) => {
    const id = String(item.id || '');
    return !id.startsWith('boss-') && !ESIM_SAMPLE_IDS.includes(id);
  });
  const merged = [...kept, ...sorted];
  const bareBody = JSON.stringify({ success: true, data: { items: merged, total: merged.length } });
  statements.push(snapshotStatement(env, LIST_PATH, bareBody));

  if (statements.length > 0) {
    // D1 batches accept arrays; chunk to stay under per-call limits.
    for (let i = 0; i < statements.length; i += 50) {
      await env.DB.batch(statements.slice(i, i + 50));
    }
  }

  const managedIds = JSON.stringify(sorted.map((product) => product.id));
  await env.DB.prepare(
    `INSERT INTO native_catalog_sync_state (provider, product_ids_json, last_synced_at, updated_at)
     VALUES (?1, ?2, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
     ON CONFLICT(provider) DO UPDATE SET product_ids_json = excluded.product_ids_json,
       last_synced_at = CURRENT_TIMESTAMP, last_error = NULL, updated_at = CURRENT_TIMESTAMP`,
  ).bind(STATE_KEY, managedIds).run();

  return { packages: packages.length, published: sorted.length };
}

export async function processScheduledBossCatalogSync(
  env: BossEnv,
): Promise<{ skipped?: string; packages?: number; published?: number }> {
  if (!env.BOSS_API_KEY) return { skipped: 'boss_not_configured' };
  const state = await env.DB.prepare(
    'SELECT last_synced_at FROM native_catalog_sync_state WHERE provider = ?1',
  ).bind(STATE_KEY).first<Pick<State, 'last_synced_at'>>();
  const lastSyncedAt = state?.last_synced_at ? Date.parse(state.last_synced_at) : 0;
  if (Number.isFinite(lastSyncedAt) && Date.now() - lastSyncedAt < AUTO_SYNC_INTERVAL_MS) {
    return { skipped: 'fresh' };
  }
  try {
    return await syncBossCatalog(env);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'BOSS catalog sync failed';
    await env.DB.prepare(
      `INSERT INTO native_catalog_sync_state (provider, product_ids_json, last_synced_at, last_error, updated_at)
       VALUES (?1, '[]', NULL, ?2, CURRENT_TIMESTAMP)
       ON CONFLICT(provider) DO UPDATE SET last_error = excluded.last_error, updated_at = CURRENT_TIMESTAMP`,
    ).bind(STATE_KEY, message.slice(0, 1000)).run();
    return { skipped: 'sync_failed' };
  }
}
