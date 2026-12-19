import type { Product as ThemeProduct, ProductVariant as ThemeProductVariant } from 'shared/src/types/product';

type Envelope<T> = {
  data: T;
  meta?: Record<string, unknown>;
};

type ErrorEnvelope = {
  error: {
    code: string;
    message: string;
    requestId?: string;
  };
};

type RequestMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface BokmooApiConfig {
  baseUrl: string;
  token?: string | null;
}

export interface BokmooEsimAttributes {
  country?: string;
  region?: string;
  destinations?: string[];
  carrier?: string;
  validityDays?: number;
  data?: {
    type?: string;
    gb?: number;
  };
  networks?: {
    technology?: string[];
  };
  hotspot?: boolean;
  activation?: string;
}

export interface BokmooApiVariant {
  id: string;
  name: string;
  salePrice: number;
  isActive?: boolean;
  attributes?: {
    esim?: BokmooEsimAttributes;
  };
}

export interface BokmooApiProduct {
  id: string;
  name: string;
  slug?: string;
  description?: string;
  price: number;
  currency?: string;
  productKind?: string;
  image?: string;
  // Storefront product DTOs and the native catalog sync expose plain URL
  // strings; the client cards API may return rich objects.
  images?: Array<string | {
    url: string;
    alt?: string;
  }>;
  typeData?: {
    esim?: BokmooEsimAttributes;
    [key: string]: unknown;
  };
  variants?: BokmooApiVariant[];
  isActive?: boolean;
  requiresShipping?: boolean;
  /** When the catalog source last changed the product; "Newest" sorts by it */
  sourceUpdatedAt?: string;
}

export interface BokmooProductListResponse {
  items: BokmooApiProduct[];
  page?: number;
  limit?: number;
  total?: number;
}

export interface BokmooApiOrderItem {
  id: string;
  productId: string;
  variantId?: string;
  productName: string;
  productKind?: string;
  quantity: number;
  unitPrice?: number;
  totalPrice?: number;
  fulfillmentStatus?: string | null;
  fulfillmentData?: Record<string, unknown> | null;
}

export interface BokmooApiOrder {
  id: string;
  orderNumber?: string;
  paymentStatus?: string;
  fulfillmentStatus?: string;
  totalAmount: number;
  currency: string;
  createdAt: string;
  updatedAt?: string;
  status?: string;
  shipments?: Array<{
    id: string; carrier: string; carrierCode?: string | null; carrierName?: string | null;
    trackingNumber: string; trackingUrl?: string | null; status: string;
    shippedAt?: string | null; deliveredAt?: string | null; estimatedDeliveryAt?: string | null; lastCheckedAt?: string | null;
    events?: Array<{ status: string; description?: string | null; occurredAt: string }>;
  }>;
  items: BokmooApiOrderItem[];
}

export interface BokmooOrderListResponse {
  items: BokmooApiOrder[];
  page?: number;
  limit?: number;
  total?: number;
}

export interface BokmooAffiliatePartner {
  id: string;
  userId: string;
  code: string;
  status: string;
  displayName?: string | null;
  email?: string | null;
  commissionRate: number;
  organizationId?: string | null;
  memberRole?: string | null;
  currency: string;
  /** What the promo code applies to. An older core sends neither: the code applies to everything. */
  scopeMode?: 'all' | 'selected' | 'except';
  scopeProductIds?: string[];
}

/** A shopper's request to open an organization. The store approves or declines it. */
export interface BokmooAffiliateApplication {
  id: string;
  organizationName: string;
  contactName: string | null;
  email: string;
  phone: string | null;
  website: string | null;
  message: string | null;
  status: 'pending' | 'approved' | 'rejected';
  reviewNote: string | null;
  organizationId: string | null;
  createdAt: string;
  reviewedAt: string | null;
}

export interface BokmooAffiliateCommission {
  id: string;
  order_id?: string;
  orderId?: string;
  order_amount?: number;
  orderAmount?: number;
  commission_rate?: number;
  commissionRate?: number;
  amount: number;
  currency: string;
  status: string;
  created_at?: string;
  createdAt?: string;
}

export interface BokmooAffiliateMember {
  id: string;
  userId: string;
  role: string;
  status: string;
  joinedAt: string;
  username?: string | null;
  email?: string | null;
  partnerId?: string | null;
  partnerCode?: string | null;
}

export interface BokmooAffiliateOrganization {
  id: string;
  ownerUserId: string;
  code: string;
  name: string;
  status: string;
  commissionRate: number;
  currency: string;
  members: BokmooAffiliateMember[];
  // who is asking, and whether they manage the members (an older core says nothing, and means the owner)
  viewerRole?: string;
  canManageMembers?: boolean;
}

export interface BokmooInstructionSet {
  ios?: string[];
  android?: string[];
  general?: string[];
}

export interface BokmooInstallSupport {
  email?: string;
  phone?: string;
}

export interface BokmooInstallSession {
  orderId: string;
  orderNumber: string;
  status: 'pending_payment' | 'processing' | 'ready' | 'installed' | 'failed' | 'expired';
  packageTitle: string;
  qrCode?: string;
  lpaString?: string;
  smdpAddress?: string;
  matchingId?: string;
  activationCode?: string;
  confirmationCode?: string | null;
  expiresAt?: string;
  instructions?: BokmooInstructionSet;
  support?: BokmooInstallSupport;
}

export class BokmooApiError extends Error {
  code: string;

  requestId?: string;

  status: number;

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message);
    this.name = 'BokmooApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export function getProductIdFromLocation(): string | null {
  if (typeof window === 'undefined') return null;

  const params = new URLSearchParams(window.location.search);
  const queryId = params.get('productId') || params.get('id');
  if (queryId) return queryId;

  const segments = window.location.pathname.split('/').filter(Boolean);
  const productsIndex = segments.lastIndexOf('products');
  if (productsIndex >= 0 && segments[productsIndex + 1]) {
    return decodeURIComponent(segments[productsIndex + 1]);
  }

  return null;
}

export function getOrderIdFromLocation(): string | null {
  if (typeof window === 'undefined') return null;

  const params = new URLSearchParams(window.location.search);
  const queryId = params.get('orderId') || params.get('id');
  if (queryId) return queryId;

  const segments = window.location.pathname.split('/').filter(Boolean);
  const ordersIndex = segments.lastIndexOf('orders');
  if (ordersIndex >= 0 && segments[ordersIndex + 1]) {
    return decodeURIComponent(segments[ordersIndex + 1]);
  }

  return null;
}

function getClientToken(): string | null {
  if (typeof window === 'undefined') return null;

  try {
    const localStorageToken = window.localStorage.getItem('auth_token');
    if (localStorageToken) return localStorageToken;
  } catch {
    // Some embedded storefront contexts disable localStorage access.
  }

  const cookieValue = `; ${document.cookie}`;
  const parts = cookieValue.split('; auth_token=');
  if (parts.length === 2) {
    return parts.pop()?.split(';').shift() || null;
  }

  return null;
}

function normalizeResponse<T>(payload: Envelope<T> | T): T {
  if (
    payload &&
    typeof payload === 'object' &&
    'data' in (payload as Envelope<T>) &&
    (payload as Envelope<T>).data !== undefined
  ) {
    return (payload as Envelope<T>).data;
  }

  return payload as T;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

function readString(source: Record<string, unknown>, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }

  return undefined;
}

function readNullableString(source: Record<string, unknown>, keys: string[]): string | null | undefined {
  for (const key of keys) {
    const value = source[key];
    if (value === null) return null;
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }
  }

  return undefined;
}

function normalizeInstructions(value: unknown): BokmooInstructionSet {
  if (!value) return {};

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return {};

    try {
      return normalizeInstructions(JSON.parse(trimmed));
    } catch {
      return { general: [trimmed] };
    }
  }

  if (Array.isArray(value)) {
    return { general: value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) };
  }

  const source = asRecord(value);
  return {
    ios: Array.isArray(source.ios)
      ? source.ios.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [],
    android: Array.isArray(source.android)
      ? source.android.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [],
    general: Array.isArray(source.general)
      ? source.general.filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      : [],
  };
}

function normalizeSupport(value: unknown, source: Record<string, unknown>): BokmooInstallSupport {
  const support = asRecord(value);
  return {
    email: readString(support, ['email']) || readString(source, ['supportEmail', 'support_email']),
    phone: readString(support, ['phone']) || readString(source, ['supportPhone', 'support_phone']),
  };
}

/**
 * Storefront API calls must stay same-origin: the configured `apiBaseUrl`
 * (for example https://api.bokmoo.com) is a server-to-server hint and the
 * native core API sends no CORS headers, so a browser fetch to it from the
 * storefront origin always fails with "Failed to fetch". The storefront
 * Worker proxies /api/* to the same core, so collapse any cross-origin base
 * to the current origin when running in a browser.
 */
function storefrontSameOriginBase(baseUrl: string): string {
  try {
    if (typeof location !== 'undefined' && !baseUrl.startsWith('/')) {
      const target = new URL(baseUrl, location.origin);
      if (target.origin !== location.origin) {
        return '';
      }
    }
  } catch {
    /* keep the configured base when it cannot be parsed */
  }
  return baseUrl;
}

async function requestEnvelope<T>(
  config: BokmooApiConfig,
  endpoint: string,
  method: RequestMethod = 'GET',
  body?: unknown
): Promise<Envelope<T>> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const resolvedToken = config.token === undefined ? getClientToken() : config.token;

  if (resolvedToken) {
    headers.Authorization = `Bearer ${resolvedToken}`;
  }

  const url = `${storefrontSameOriginBase(config.baseUrl.replace(/\/$/, ''))}${endpoint}`;
  const response = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });

  const json = await response.json().catch(() => ({}));

  if (!response.ok) {
    const error = (json as ErrorEnvelope).error;
    throw new BokmooApiError(
      response.status,
      error?.code || 'API_ERROR',
      error?.message || `Request failed with status ${response.status}`,
      error?.requestId
    );
  }

  if (
    json &&
    typeof json === 'object' &&
    'data' in (json as Envelope<T>) &&
    (json as Envelope<T>).data !== undefined
  ) {
    return json as Envelope<T>;
  }

  return { data: json as T };
}

async function request<T>(
  config: BokmooApiConfig,
  endpoint: string,
  method: RequestMethod = 'GET',
  body?: unknown
): Promise<T> {
  const envelope = await requestEnvelope<T>(config, endpoint, method, body);
  return normalizeResponse<T>(envelope);
}

function buildEsimSummary(source?: BokmooEsimAttributes): string {
  const data = source?.data?.gb ? `${source.data.gb}GB` : 'Flexible data';
  const validity = source?.validityDays ? `${source.validityDays} Days` : 'Flexible validity';
  return `${data} / ${validity}`;
}

function buildTechnologyLabel(source?: BokmooEsimAttributes): string {
  const technology = source?.networks?.technology?.filter(Boolean) || [];
  return technology.length ? `${technology.join('/')} High Speed` : '4G/5G High Speed';
}

function mapVariant(variant: BokmooApiVariant): ThemeProductVariant {
  const esim = variant.attributes?.esim;
  return {
    id: variant.id,
    name: displayProductTitle(variant.name),
    value: buildEsimSummary(esim),
    type: 'STYLE',
    price: variant.salePrice,
    inventory: variant.isActive === false ? 0 : 99,
  };
}

// Odoo-synced catalog names carry an internal "[SKU] " prefix (and sometimes a
// trailing version token) that must never reach the storefront shelf.
export function displayProductTitle(name: string | null | undefined): string {
  const cleaned = String(name || '')
    .replace(/^\[[^\]]*\]\s*/, '')
    .replace(/\s+V\d+$/i, '')
    .trim();
  return cleaned || String(name || '');
}

// Catalog media URLs are core-relative ("/media/..."); the shop host has no
// /media route, so resolve them against the core API base before rendering.
export function resolveBokmooMediaUrl(url: string | null | undefined, apiBaseUrl?: string): string | null {
  const value = String(url || '').trim();
  if (!value) return null;
  if (/^(https?:)?\/\//i.test(value) || value.startsWith('data:')) return value;
  if (!apiBaseUrl) return value;
  return `${apiBaseUrl.replace(/\/+$/, '')}${value.startsWith('/') ? '' : '/'}${value}`;
}

export function mapBokmooApiProductToThemeProduct(product: BokmooApiProduct): ThemeProduct {
  const esim = product.typeData?.esim;
  const firstImage = product.images?.[0];
  const imageUrl = (typeof firstImage === 'string' ? firstImage : firstImage?.url) || product.image;
  const regionTag = esim?.region || esim?.country || 'Travel';
  const technology = buildTechnologyLabel(esim);
  // The core's product-level price is the odoo list price; the sellable
  // amount is the variant sale price. Prefer the cheapest active variant so
  // the storefront "Starting at" figure matches what checkout actually bills.
  const variantPrices = (product.variants || [])
    .map((variant) => Number(variant.salePrice || 0))
    .filter((price) => price > 0);
  const sellablePrice = variantPrices.length > 0
    ? Math.min(...variantPrices)
    : Number(product.price || 0);

  return {
    id: product.id,
    name: displayProductTitle(product.name),
    description: product.description ?? '',
    price: sellablePrice,
    sku: product.slug || product.id,
    productKind: product.productKind,
    category: {
      id: esim?.region || 'esim',
      name: esim?.region || 'eSIM Plans',
      slug: (esim?.region || 'esim').toLowerCase().replace(/\s+/g, '-'),
      level: 1,
      isActive: true,
      productCount: 0,
    },
    tags: [regionTag, esim?.carrier || 'Carrier', technology].filter(Boolean),
    images: imageUrl
      ? [
          {
            id: `${product.id}-image`,
            url: imageUrl,
            alt: product.name,
            order: 0,
            isMain: true,
          },
        ]
      : [],
    variants: (product.variants || []).map(mapVariant),
    inventory: {
      quantity: 99,
      reserved: 0,
      available: 99,
      lowStockThreshold: 5,
      isInStock: true,
      isLowStock: false,
      trackInventory: false,
    },
    specifications: [
      { name: 'Coverage', value: esim?.country || esim?.region || 'Global' },
      { name: 'Data', value: esim?.data?.gb ? `${esim.data.gb}GB` : 'Flexible' },
      { name: 'Validity', value: esim?.validityDays ? `${esim.validityDays} Days` : 'Flexible' },
      { name: 'Carrier', value: esim?.carrier || 'Local carrier' },
      { name: 'Network', value: technology },
    ],
    isActive: true,
    isFeatured: true,
    rating: 4.9,
    reviewCount: 1200,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export function mapBokmooApiOrderToThemeOrder(order: BokmooApiOrder) {
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    userId: '',
    status: order.status || order.fulfillmentStatus || order.paymentStatus || 'PROCESSING',
    paymentStatus: order.paymentStatus || 'PAID',
    totalAmount: Number(order.totalAmount || 0),
    currency: order.currency || 'USD',
    shippingAddress: null,
    shipments: (order.shipments || []).map((shipment) => ({ ...shipment, trackingUrl: shipment.trackingUrl || null, shippedAt: shipment.shippedAt || null, deliveredAt: shipment.deliveredAt || null, estimatedDeliveryAt: shipment.estimatedDeliveryAt || null, lastCheckedAt: shipment.lastCheckedAt || null })),
    items: (order.items || []).map((item) => {
      const quantity = Number(item.quantity || 1);
      const unitPrice = Number(item.unitPrice ?? item.totalPrice ?? 0);
      const totalPrice = Number(item.totalPrice ?? unitPrice * quantity);

      return {
        id: item.id,
        productId: item.productId,
        productName: item.productName,
        variantId: item.variantId || '',
        quantity,
        unitPrice,
        totalPrice,
        fulfillmentStatus: item.fulfillmentStatus || null,
        fulfillmentData: item.fulfillmentData || null,
      };
    }),
    createdAt: order.createdAt,
    updatedAt: order.updatedAt || order.createdAt,
    cancelReason: null,
    cancelledAt: null,
  };
}

export function normalizeProductForTheme(product: ThemeProduct | BokmooApiProduct): ThemeProduct {
  const candidate = product as ThemeProduct;

  if (
    candidate &&
    typeof candidate === 'object' &&
    Array.isArray(candidate.images) &&
    Array.isArray(candidate.variants) &&
    candidate.category &&
    candidate.inventory
  ) {
    return candidate;
  }

  return mapBokmooApiProductToThemeProduct(product as BokmooApiProduct);
}

export function normalizeInstallSession(session: BokmooInstallSession | Record<string, unknown>): BokmooInstallSession {
  const source = asRecord(session);
  const matchingId = readString(source, ['matchingId', 'matching_id', 'activationCode', 'activation_code']);
  const activationCode = readString(source, ['activationCode', 'activation_code', 'matchingId', 'matching_id']);
  const smdpAddress = readString(source, ['smdpAddress', 'smdp_address', 'smdpServer', 'smdp_server', 'smdp']);
  const lpaString =
    readString(source, ['lpaString', 'lpa_string', 'lpa', 'qrCodeContent', 'qr_code_content']) ||
    (smdpAddress && (matchingId || activationCode)
      ? `LPA:1$${smdpAddress}$${matchingId || activationCode}`
      : '');
  const qrCode =
    readString(source, ['qrCode', 'qr_code', 'qrCodeUrl', 'qr_code_url', 'qrCodeContent', 'qr_code_content']) ||
    lpaString;
  const instructions = normalizeInstructions(source.instructions);

  return {
    ...(session as BokmooInstallSession),
    orderId: readString(source, ['orderId', 'order_id']) || (session as BokmooInstallSession).orderId || '',
    orderNumber: readString(source, ['orderNumber', 'order_number']) || (session as BokmooInstallSession).orderNumber || '',
    status: ((readString(source, ['status']) || (session as BokmooInstallSession).status || 'processing') as BokmooInstallSession['status']),
    packageTitle:
      readString(source, ['packageTitle', 'package_title']) ||
      (session as BokmooInstallSession).packageTitle ||
      'BOKMOO eSIM',
    qrCode,
    activationCode: activationCode || '',
    matchingId: matchingId || '',
    lpaString,
    smdpAddress,
    confirmationCode:
      readNullableString(source, ['confirmationCode', 'confirmation_code', 'confirmCode', 'confirm_code']) ?? null,
    instructions: {
      ios: instructions.ios || [],
      android: instructions.android || [],
      general: instructions.general || [],
    },
    support: normalizeSupport(source.support, source),
  };
}

export async function getBokmooProducts(
  config: BokmooApiConfig,
  // type: null asks for the whole catalog, with no type at all in the query
  params: { page?: number; limit?: number; locale?: string; country?: string; type?: string | null } = {}
): Promise<BokmooProductListResponse> {
  const search = new URLSearchParams();
  search.set('page', String(params.page || 1));
  search.set('limit', String(params.limit || 12));
  search.set('locale', params.locale || 'en');
  if (params.type !== null) search.set('type', params.type || 'esim');
  if (params.country) search.set('country', params.country);
  const envelope = await requestEnvelope<BokmooProductListResponse | BokmooApiProduct[]>(config, `/api/products?${search.toString()}`);
  const meta = envelope.meta || {};
  const data = envelope.data;
  const items = Array.isArray(data) ? data : data.items || [];
  const page = Number(meta.page || (!Array.isArray(data) ? data.page : undefined) || params.page || 1);
  const limit = Number(meta.limit || (!Array.isArray(data) ? data.limit : undefined) || params.limit || 12);
  const total = Number(meta.total || (!Array.isArray(data) ? data.total : undefined) || items.length);

  return {
    ...(Array.isArray(data) ? {} : data),
    items,
    page,
    limit,
    total,
  };
}

/** How many products the whole-catalog read asks for at once; the official store has well under that. */
export const BOKMOO_CATALOG_READ_SIZE = 250;

/**
 * The whole catalog in one read, for assortments the store filters itself (cards only, or cards and
 * plans). It asks for the first page without a `type`, the one request every deployment answers with
 * every product: with a `type` the store answers from per-query snapshots that hold one assortment only.
 */
export async function getBokmooCatalog(
  config: BokmooApiConfig,
  params: { locale?: string } = {}
): Promise<BokmooProductListResponse> {
  return getBokmooProducts(config, { page: 1, limit: BOKMOO_CATALOG_READ_SIZE, locale: params.locale, type: null });
}

export async function getBokmooProduct(
  config: BokmooApiConfig,
  productId: string,
  locale: string = 'en'
): Promise<BokmooApiProduct> {
  return request<BokmooApiProduct>(config, `/api/products/${productId}?locale=${locale}`);
}

export async function getBokmooOrder(
  config: BokmooApiConfig,
  orderId: string
): Promise<BokmooApiOrder> {
  return request<BokmooApiOrder>(config, `/api/orders/${orderId}`);
}

export async function getBokmooOrders(
  config: BokmooApiConfig,
  params: { page?: number; limit?: number; status?: string } = {}
): Promise<BokmooOrderListResponse> {
  const search = new URLSearchParams();
  search.set('page', String(params.page || 1));
  search.set('limit', String(params.limit || 10));
  if (params.status) search.set('status', params.status);

  const envelope = await requestEnvelope<BokmooOrderListResponse | BokmooApiOrder[]>(config, `/api/orders?${search.toString()}`);
  const meta = envelope.meta || {};
  const data = envelope.data;
  const items = Array.isArray(data) ? data : data.items || [];
  const page = Number(meta.page || (!Array.isArray(data) ? data.page : undefined) || params.page || 1);
  const limit = Number(meta.limit || (!Array.isArray(data) ? data.limit : undefined) || params.limit || 10);
  const total = Number(meta.total || (!Array.isArray(data) ? data.total : undefined) || items.length);

  return {
    ...(Array.isArray(data) ? {} : data),
    items,
    page,
    limit,
    total,
  };
}

export async function getBokmooInstallSession(
  config: BokmooApiConfig,
  orderId: string
): Promise<BokmooInstallSession> {
  const session = await request<BokmooInstallSession>(config, `/api/orders/${orderId}/install-session`);
  return normalizeInstallSession(session);
}

const affiliateBase = '/api/v1/plugins/affiliate/store';

export async function getBokmooAffiliatePartner(config: BokmooApiConfig): Promise<BokmooAffiliatePartner> {
  return request<BokmooAffiliatePartner>(config, `${affiliateBase}/partners/me`);
}

export async function registerBokmooAffiliatePartner(
  config: BokmooApiConfig,
  input: { displayName: string; organizationCode?: string }
): Promise<BokmooAffiliatePartner> {
  return request<BokmooAffiliatePartner>(config, `${affiliateBase}/partners/register`, 'POST', input);
}

export async function getBokmooAffiliateCommissions(config: BokmooApiConfig): Promise<BokmooAffiliateCommission[]> {
  const result = await request<{ items: BokmooAffiliateCommission[] }>(config, `${affiliateBase}/commissions`);
  return result.items || [];
}

export async function getBokmooAffiliateOrganization(config: BokmooApiConfig): Promise<BokmooAffiliateOrganization> {
  return request<BokmooAffiliateOrganization>(config, `${affiliateBase}/organizations/me`);
}

/** The shopper's latest application to open an organization, or null when they never applied. */
export async function getBokmooAffiliateApplication(config: BokmooApiConfig): Promise<BokmooAffiliateApplication | null> {
  try {
    return await request<BokmooAffiliateApplication>(config, `${affiliateBase}/organizations/applications/mine`);
  } catch (cause) {
    if (cause instanceof BokmooApiError && cause.status === 404) return null;
    throw cause;
  }
}

/** Organizations are opened by the store: the shopper applies and waits for its answer. */
export async function applyForBokmooAffiliateOrganization(
  config: BokmooApiConfig,
  input: { organizationName: string; contactName?: string; email?: string; phone?: string; website?: string; message?: string }
): Promise<BokmooAffiliateApplication> {
  return request<BokmooAffiliateApplication>(config, `${affiliateBase}/organizations/applications`, 'POST', input);
}

export async function addBokmooAffiliateMember(
  config: BokmooApiConfig,
  organizationId: string,
  input: { email: string; role: 'INFLUENCER' | 'MANAGER' }
): Promise<{ organizationId: string; userId: string; role: string }> {
  return request(config, `${affiliateBase}/organizations/${encodeURIComponent(organizationId)}/members`, 'POST', input);
}

export async function getBokmooOrganizationCommissions(config: BokmooApiConfig): Promise<BokmooAffiliateCommission[]> {
  const result = await request<{ items: BokmooAffiliateCommission[] }>(config, `${affiliateBase}/organizations/commissions`);
  return result.items || [];
}

function affiliateSession(config: BokmooApiConfig): Record<string, string> {
  const token = config.token === undefined ? getClientToken() : config.token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * A form POST, sent with XMLHttpRequest on purpose. Storefront builds wrap window.fetch in a request monitor, and an
 * older build reads every request body as JSON: a form upload reached the store and was then reported to the page
 * as failed. This way does not go through that wrapper.
 */
function postForm(url: string, headers: Record<string, string>, form: FormData): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', url, true);
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value);
    request.timeout = 60000;
    request.onload = () => resolve({ status: request.status, body: request.responseText });
    request.onerror = () => reject(new Error('The form could not be sent'));
    request.ontimeout = () => reject(new Error('The form could not be sent'));
    request.send(form);
  });
}

/** Sends the screenshot of the follower counts that goes with an application to open an organization. One per account. */
export async function uploadBokmooAffiliateScreenshot(config: BokmooApiConfig, file: Blob): Promise<void> {
  const form = new FormData();
  form.append('file', file, 'followers');
  const answered = await postForm(`${storefrontSameOriginBase(config.baseUrl.replace(/\/$/, ''))}${affiliateBase}/organizations/applications/screenshot`, affiliateSession(config), form);
  if (answered.status >= 200 && answered.status < 300) return;
  const json = JSON.parse(answered.body) as { error?: { code?: string; message?: string; requestId?: string } } | null;
  throw new BokmooApiError(answered.status, json?.error?.code || 'API_ERROR', json?.error?.message || `Request failed with status ${answered.status}`, json?.error?.requestId);
}

/** An image as a data: address. The storefront's content security policy (older builds too) lets data: images show, and not blob: ones. */
export function imageDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('The image could not be read'));
    reader.readAsDataURL(blob);
  });
}

/** The screenshot the account sent as a data: address, or null when they sent none. */
export async function getBokmooAffiliateScreenshot(config: BokmooApiConfig): Promise<string | null> {
  const response = await fetch(`${storefrontSameOriginBase(config.baseUrl.replace(/\/$/, ''))}${affiliateBase}/organizations/applications/screenshot`, {
    headers: { ...affiliateSession(config), Accept: 'image/*' }, cache: 'no-store',
  });
  if (response.status === 404) return null;
  if (response.ok) return imageDataUrl(await response.blob());
  const json = await response.json().catch(() => ({}));
  throw new BokmooApiError(response.status, json?.error?.code || 'API_ERROR', json?.error?.message || `Request failed with status ${response.status}`, json?.error?.requestId);
}

export type PromotionClaimState = 'available' | 'claimed' | 'locked' | 'used';

export async function promotionClaim(id: string, claim = false): Promise<PromotionClaimState> {
  const host = typeof window === 'undefined' ? undefined : (window as Window & {
    __JIFFOO_THEME_HOST__?: {
      shopperPromotion?: (id: string, claim: boolean) => Promise<{ status: number; data?: { state: PromotionClaimState } }>;
    };
  }).__JIFFOO_THEME_HOST__?.shopperPromotion;
  const answer = host ? await host(id, claim) : null;
  if (answer && !answer.data) {
    throw new BokmooApiError(answer.status, answer.status === 401 ? 'UNAUTHORIZED' : 'OFFER_UNAVAILABLE', 'Offer unavailable');
  }
  const result = answer?.data ?? await request<{state: PromotionClaimState}>(
    {baseUrl: ''}, '/api/v1/promotions/' + encodeURIComponent(id) + '/claim',
    claim ? 'POST' : 'GET', claim ? {} : undefined
  );
  if (!['available', 'claimed', 'locked', 'used'].includes(result?.state)) throw new Error('Offer unavailable');
  return result.state;
}
