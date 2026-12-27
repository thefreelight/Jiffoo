import { tryNativeAuth, type NativeAuthEnv } from './auth';
import { tryNativeIdentityLogin } from './identity-login';
import { tryNativeCart } from './cart';
import { tryNativeOrderRead } from './orders';
import { tryNativeAdminOrders } from './admin-orders';
import { tryNativeAdminWrites, processNativePendingRefunds } from './admin-writes';
import { tryNativeAdminWebhooks } from './admin-webhooks';
import { tryNativeAdminUsers } from './admin-users';
import { tryNativeAdminStaff } from './admin-staff';
import { processNativeDomesticShipmentTracking, tryNativeShipping } from './shipping';
import { tryNativeShipmentRead } from './shipments';
import { releaseStaleInventoryReservations, tryNativeCheckout } from './checkout';
import { tryNativeAddressBook } from './address-book';
import { tryNativeBokmooNotifications } from './bokmoo-notifications';
import { tryNativeBokmooPromotions } from './bokmoo-promotions';
import { tryNativeI18nLocales } from './i18n-locales';
import { tryNativeI18nPlugin } from './i18n-plugin';
import { tryNativePluginOrders } from './plugin-orders';
import { processCheckoutOutbox } from './outbox';
import { tryNativeShopperAccount } from './shopper-account';
import { processNativeExternalOrderRetries, processNativeOdooShipmentPoll, tryNativeExternalOrderSync } from './external-orders';
import { processNativeEmailOutbox } from './mail-outbox';
import { tryNativeAffiliate } from './affiliate';
import { tryCreatorCrm } from './creator-crm';
import { tryNativeSupportHub } from './support-hub';
import { tryNativePluginSettings } from './plugin-settings';
import { tryNativePlatformOffers } from './platform-offers';
import { tryNativeIntegrationAdmin } from './integration-admin';
import { tryNativeInstall } from './install';
import { importSnapshots } from './snapshot-import';
import { tryNativeAdminDashboard } from './admin-dashboard';
import { tryNativeAdminProducts } from './admin-products';
import { tryNativeAdminInventory } from './admin-inventory';
import { compiledNativePluginModules, runNativePluginModuleWork, tryNativePluginModuleRoutes } from './native-plugin-modules/runtime';
import { tryNativeAdminApiTokens } from './admin-api-tokens';
import { nativeUpgradeVersion } from './upgrade-version';
import { handleAppVersionLatest } from './app-version';
import { tryNativeUpgradeStatus } from './upgrade-status';
import { tryNativeAdminSettings } from './admin-settings';
import { tryNativeAdminThemes } from './admin-themes';
import { captureNativeError, tryNativeAdminErrors } from './admin-errors';
import { tryNativeSeoRedirects } from './seo-redirects';
import { tryNativeSeoStore } from './seo-store';
import { tryNativeMailBounces } from './mail-bounces';
import { tryNativeMailReceipts } from './mail-receipts';
import { processScheduledOdooCatalogSync, tryNativeOdooCatalogSync } from './odoo-catalog';
import { processScheduledBossCatalogSync } from './boss-upstream';
import { readSnapshotWithProductCopy, type Snapshot } from './snapshot-read';
import { tryNativeAdminEsimAssets, tryNativeEsimAssets, tryNativeEsimInstallSession } from './esim-assets';
import { tryNativeEsimPackages, tryNativeEsimPackageSwitch } from './esim-packages';
import { catchUpEsimIssuedMails, syncBossOrderStatuses } from './boss-orders';
import { authenticateNativeAdmin } from './auth';
import { authenticateJobsUser, processNativeJobsSync, tryNativeJobsAdminProxy, tryNativeJobsProxy, type NativeJobsProxyEnv } from './jobs-proxy';
import { tryNativeRemoteRadarApplications } from './remoteradar-applications';
import { tryNativeRemoteRadarAudit } from './remoteradar-audit';
import { expireNativeCurrencyReservations, expireNativeWalletReservations, tryNativeWallet } from './native-wallet';
import { tryNativeAvailableMethods } from './available-methods';
import { tryNativeSubscription } from './native-subscription';
import { expireRemoteRadarCreditGrants, tryNativeRemoteRadarEntitlements } from './remoteradar-entitlements';
import { tryNativeRemoteRadarSmtp } from './remoteradar-smtp';
import { tryNativeRemoteRadarExternalApply } from './remoteradar-external-apply';
import { processPendingRemoteRadarResumeDocuments, tryNativeRemoteRadarResumeDocuments } from './remoteradar-resumes';
import { tryNativePlatformConnection } from './platform-connection';
import { tryNativeMarketplace } from './marketplace';
import { isExpectedNativeSchemaVersion } from './health';
import { tryPostoryCompat } from './postory-store';
import { tryNativeCoupon } from './coupon';
import { tryNativeImagerAi } from './imager-ai';
import { processNativeVideoTasks, tryNativeVideoAi } from './video-ai';
import { tryNativePublicAuthConfig } from './public-auth-config';
import { tryNativeGatewayFallbacks } from './gateway-fallbacks';
import { tryNativeProductsSearch } from './products-search';
import { processScheduledToolDiscovery, tryNativeToolDirectoryTrending, tryNativeToolDiscovery } from './tool-discovery';
import { nativeOdooMediaUrl } from './odoo';
import { tryNativeBokmooConnect } from './bokmoo-connect';
import { tryNativeFirepathCore } from './firepath-core';
import { tryNativeCrosspilotBridge } from './crosspilot-bridge';
import { processNativeGameStats, tryNativeGameStats } from './game-stats';
import { tryNativeTraffic } from './traffic';
import { tryNativeStorefrontPluginScripts } from './storefront-plugin-scripts';
import { dispatchNativeRoute, type NativeRouteHandler } from './route-dispatcher';
import { runNamedScheduledJobs, type NamedScheduledJob } from './scheduled-jobs';

type WorkerEnv = Cloudflare.Env & NativeAuthEnv & NativeJobsProxyEnv & {
  DEMO_MODE?: string;
  EXPECTED_D1_SCHEMA_VERSION?: string;
  BOSS_API_KEY?: string;
  BOSS_BASE_URL?: string;
  ORDER_NUMBER_PREFIX?: string;
};

interface ProductDetail {
  id: string;
  name: string;
  productKind: 'goods' | 'consumable' | 'service';
  images?: string[];
  /** Billing currency (ISO 4217) — BOSS eSIM plans are CNY. */
  currency?: string;
  stock: number;
  variants: Array<{
    id: string;
    name?: string | null;
    salePrice: number;
    baseStock: number;
    isActive: boolean;
    attributes?: Record<string, unknown> | null;
  }>;
}

const NATIVE_READ_PATHS = [
  /^\/api\/v1\/products(?:\/[^/]+)?$/,
  /^\/api\/v1\/store(?:\/.*)?$/,
  /^\/api\/v1\/themes(?:\/.*)?$/,
  /^\/api\/v1\/extensions\/theme-extensions\/embeds$/,
  /^\/api\/v1\/install\/status$/,
  /^\/api\/v1\/admin\/themes\/admin\/active$/,
  /^\/api\/v1\/admin\/commercial-package\/branding$/,
  /^\/api\/v1\/shop\/plugins(?:\/.*)?$/,
  /^\/api\/v1\/shop\/auth\/(?:capabilities|providers)$/,
];

function runtimeHeaders(runtime: string, headers?: HeadersInit): Headers {
  const result = new Headers(headers);
  result.set('x-jiffoo-runtime', runtime);
  return result;
}

export function normalizePublicApiRequest(request: Request): Request {
  const url = new URL(request.url);
  // Bare plugin runtime mount (e.g. /plugins/support-hub/store/config, fetched
  // by plugin storefront slots proxied from the Shop Worker) maps onto the
  // versioned native namespace so adapters match it instead of silently
  // falling back to CORE_ORIGIN.
  if (url.pathname === '/plugins' || url.pathname.startsWith('/plugins/')) {
    url.pathname = `/api/v1${url.pathname}`;
    return new Request(url, request);
  }
  if (!url.pathname.startsWith('/api/') || url.pathname.startsWith('/api/v1/')) return request;
  url.pathname = `/api/v1/${url.pathname.slice('/api/'.length)}`;
  return new Request(url, request);
}

function isNativeRead(request: Request, url: URL): boolean {
  return request.method === 'GET' && NATIVE_READ_PATHS.some((pattern) => pattern.test(url.pathname));
}

/**
 * True when forwarding would send the request back to this worker: every tracked instance sets
 * CORE_ORIGIN to its own address, so there is no second service behind that name and the edge
 * can only answer the loop with a 522 after a second's wait. An origin that cannot be parsed
 * is not a place a request can be sent to either.
 */
function pointsBackAtThisWorker(requestUrl: URL, origin: string): boolean {
  try {
    return new URL(origin).host.toLowerCase() === requestUrl.host.toLowerCase();
  } catch {
    return true;
  }
}

function notRouted(url: URL): Response {
  const message = `No handler for ${url.pathname} on this instance`;
  return Response.json({ success: false, error: { code: 'ROUTE_NOT_FOUND', message }, message }, {
    status: 404,
    headers: runtimeHeaders('cloudflare-native-unrouted', { 'cache-control': 'no-store' }),
  });
}

async function proxy(request: Request, env: WorkerEnv): Promise<Response> {
  const incoming = new URL(request.url);
  // A request no native handler took is normally passed to the legacy backend. Answering it
  // as unknown here keeps "not implemented on this instance" from looking like an outage.
  if (pointsBackAtThisWorker(incoming, env.CORE_ORIGIN)) return notRouted(incoming);
  const target = new URL(incoming.pathname + incoming.search, env.CORE_ORIGIN);
  const upstream = await fetch(target, {
    method: request.method,
    headers: request.headers,
    body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
    redirect: 'manual',
  });
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: runtimeHeaders('cloudflare-fallback-origin', upstream.headers),
  });
}

function snapshotResponse(snapshot: Snapshot): Response {
  return new Response(snapshot.payload, {
    status: snapshot.status_code,
    headers: runtimeHeaders('cloudflare-native-d1', {
      'content-type': snapshot.content_type,
      'cache-control': 'public, max-age=30, stale-while-revalidate=120',
    }),
  });
}

function nativeSnapshotUnavailable(url: URL): Response {
  return Response.json({
    success: false,
    error: {
      code: 'NATIVE_SNAPSHOT_UNAVAILABLE',
      message: 'This read is not available until its D1 snapshot has been imported',
      details: { path: url.pathname + url.search },
    },
  }, {
    status: 503,
    headers: runtimeHeaders('cloudflare-native-d1-authoritative', {
      'cache-control': 'no-store',
      'retry-after': '60',
    }),
  });
}

async function serveNativeRead(url: URL, env: WorkerEnv, _ctx: ExecutionContext): Promise<Response> {
  const snapshot = await readSnapshotWithProductCopy(url, env);
  // Do not refresh CORE_ORIGIN from a customer request. This keeps the
  // public catalog/store/payment/shipping reads Cloudflare-native and makes
  // stale/missing imports visible instead of silently reintroducing K8s.
  if (!snapshot) {
    // An instance without an embeds snapshot simply has zero theme embeds
    // configured — a normal state, not an error. The storefront injector
    // treats any non-OK as "none", so answering the empty set keeps every
    // page load from logging a 503.
    if (url.pathname === '/api/v1/extensions/theme-extensions/embeds') {
      return Response.json({ success: true, data: { items: [] } }, {
        headers: runtimeHeaders('cloudflare-native-d1-authoritative', { 'cache-control': 'no-store' }),
      });
    }
    return nativeSnapshotUnavailable(url);
  }
  return snapshotResponse(snapshot);
}

async function loadProduct(productId: string, env: WorkerEnv): Promise<ProductDetail | null> {
  const url = new URL(`/api/v1/products/${encodeURIComponent(productId)}`, 'https://native.invalid');
  // Checkout/cart product resolution is also D1-authoritative. An explicit
  // import must populate this snapshot before the product can be purchased.
  const snapshot = await readSnapshotWithProductCopy(url, env);
  if (!snapshot || snapshot.status_code !== 200) return null;
  const envelope: unknown = JSON.parse(snapshot.payload);
  if (!envelope || typeof envelope !== 'object' || !('data' in envelope)) return null;
  return (envelope as { data: ProductDetail }).data;
}

async function serveAsset(url: URL, env: WorkerEnv): Promise<Response> {
  const key = url.pathname.startsWith('/extensions/')
    ? url.pathname.replace(/^\//, '')
    : url.pathname.replace(/^\/uploads\//, 'uploads/');
  if (key.includes('..')) return Response.json({ error: 'INVALID_ASSET_PATH' }, { status: 400 });
  const object = await env.ASSETS.get(key);
  if (!object) return Response.json({ error: 'ASSET_NOT_FOUND' }, { status: 404 });
  const headers = runtimeHeaders('cloudflare-native-r2');
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);
  headers.set('cache-control', 'public, max-age=3600');
  return new Response(object.body, { headers });
}

export async function serveOdooMedia(url: URL, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
  const match = url.pathname.match(/^\/media\/odoo-product-(\d+)$/);
  if (!match) return Response.json({ error: 'MEDIA_NOT_FOUND' }, { status: 404 });
  const version = (url.searchParams.get('v') || 'initial').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 80);
  const key = `media/odoo/product-${match[1]}-${version}.png`;
  const cached = await env.ASSETS.get(key);
  if (cached) {
    const headers = runtimeHeaders('cloudflare-native-r2');
    cached.writeHttpMetadata(headers);
    headers.set('etag', cached.httpEtag);
    headers.set('cache-control', 'public, max-age=86400, s-maxage=604800, immutable');
    return new Response(cached.body, { headers });
  }
  const sourceUrl = await nativeOdooMediaUrl(env, match[1]);
  if (!sourceUrl) return Response.json({ error: 'MEDIA_SOURCE_NOT_CONFIGURED' }, { status: 503 });
  const upstream = await fetch(sourceUrl, {
    cf: { cacheTtl: 604800, cacheEverything: true },
  });
  if (!upstream.ok || !upstream.body) return Response.json({ error: 'MEDIA_UPSTREAM_UNAVAILABLE' }, { status: 502 });
  const contentType = upstream.headers.get('content-type') || 'image/png';
  if (!contentType.startsWith('image/')) return Response.json({ error: 'MEDIA_UPSTREAM_INVALID' }, { status: 502 });
  const contentLength = Number(upstream.headers.get('content-length') || 0);
  if (contentLength > 5 * 1024 * 1024) return Response.json({ error: 'MEDIA_UPSTREAM_TOO_LARGE' }, { status: 502 });
  const [responseBody, cacheBody] = upstream.body.tee();
  ctx.waitUntil(env.ASSETS.put(key, cacheBody, {
    httpMetadata: { contentType, cacheControl: 'public, max-age=86400, s-maxage=604800, immutable' },
  }));
  return new Response(responseBody, { headers: runtimeHeaders('cloudflare-native-origin-stream', { 'content-type': contentType, 'cache-control': 'public, max-age=86400, s-maxage=604800, immutable' }) });
}

interface NativeRouteContext {
  request: Request;
  nativeRequest: Request;
  url: URL;
  env: WorkerEnv;
  ctx: ExecutionContext;
}

/**
 * Ordered native route dispatch table.
 *
 * Each entry declares its architectural domain so core framework endpoints,
 * embedded plugins, legacy product-specific modules, and compiled
 * `NativePluginModule` hooks remain explicitly visible while preserving exact
 * path-matching precedence.
 */
export const NATIVE_ROUTE_HANDLERS: readonly NativeRouteHandler<NativeRouteContext>[] = [
  // --- Core health, version, and upgrade ---
  {
    name: 'health',
    domain: 'core',
    handle: async ({ url, env }) => {
      if (url.pathname !== '/health') return null;
      const row = await env.DB.prepare("SELECT value FROM runtime_metadata WHERE key = 'core_schema_version'")
        .first<{ value: string }>();
      const schemaHealthy = isExpectedNativeSchemaVersion(row?.value, env.EXPECTED_D1_SCHEMA_VERSION);
      return Response.json({
        status: schemaHealthy ? 'ok' : 'degraded',
        service: 'jiffoo-native-core-api',
        runtime: 'cloudflare-workers-free',
        version: env.RUNTIME_VERSION,
        d1Schema: row?.value ?? null,
        pluginModules: compiledNativePluginModules(),
      }, { status: schemaHealthy ? 200 : 503, headers: runtimeHeaders('cloudflare-native') });
    },
  },
  {
    name: 'upgrade-version',
    domain: 'core',
    handle: ({ nativeRequest, env }) =>
      nativeRequest.method === 'GET' && nativeRequest.url.includes('/api/v1/upgrade/version')
        ? nativeUpgradeVersion(env)
        : null,
  },
  {
    name: 'app-version-latest',
    domain: 'core',
    handle: ({ nativeRequest, url, env }) =>
      nativeRequest.method === 'GET' && url.pathname === '/api/v1/app/version/latest'
        ? handleAppVersionLatest(nativeRequest, env)
        : null,
  },
  { name: 'upgrade-status', domain: 'core', handle: ({ nativeRequest, env }) => tryNativeUpgradeStatus(nativeRequest, env) },
  { name: 'admin-settings', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminSettings(nativeRequest, env) },
  { name: 'admin-themes', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminThemes(nativeRequest, env) },
  { name: 'admin-errors', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminErrors(nativeRequest, env) },
  { name: 'seo-redirects', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeSeoRedirects(nativeRequest, env) },
  { name: 'seo-store', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeSeoStore(nativeRequest, env) },
  { name: 'mail-bounces', domain: 'core', handle: ({ nativeRequest, env }) => tryNativeMailBounces(nativeRequest, env) },
  { name: 'mail-receipts', domain: 'core', handle: ({ nativeRequest, env }) => tryNativeMailReceipts(nativeRequest, env) },
  { name: 'public-auth-config', domain: 'core', handle: ({ nativeRequest, env }) => tryNativePublicAuthConfig(nativeRequest, env) },
  { name: 'gateway-fallbacks', domain: 'core', handle: ({ nativeRequest }) => tryNativeGatewayFallbacks(nativeRequest) },
  {
    name: 'r2-assets',
    domain: 'core',
    handle: ({ request, url, env }) =>
      request.method === 'GET' && (url.pathname.startsWith('/uploads/') || url.pathname.startsWith('/extensions/'))
        ? serveAsset(url, env)
        : null,
  },
  {
    name: 'odoo-media',
    domain: 'embedded-plugin',
    handle: ({ request, url, env, ctx }) =>
      request.method === 'GET' && url.pathname.startsWith('/media/odoo-product-')
        ? serveOdooMedia(url, env, ctx)
        : null,
  },
  { name: 'snapshot-import', domain: 'core', handle: ({ nativeRequest, env }) => importSnapshots(nativeRequest, env) },
  { name: 'install', domain: 'core', handle: ({ nativeRequest, env }) => tryNativeInstall(nativeRequest, env) },

  // --- Embedded product & plugin adapters (pre-snapshot precedence) ---
  {
    name: 'remoteradar-jobs-proxy',
    domain: 'embedded-product',
    handle: ({ nativeRequest, env, ctx }) =>
      tryNativeJobsProxy(nativeRequest, env, async (req) => authenticateJobsUser(req, env), (promise) => ctx.waitUntil(promise)),
  },
  {
    name: 'remoteradar-jobs-admin-proxy',
    domain: 'embedded-product',
    handle: ({ nativeRequest, env }) =>
      tryNativeJobsAdminProxy(nativeRequest, env, async (req) => authenticateNativeAdmin(req, env as never) ?? null),
  },
  { name: 'remoteradar-resumes', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeRemoteRadarResumeDocuments(nativeRequest, env) },
  { name: 'remoteradar-audit', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeRemoteRadarAudit(nativeRequest, env) },
  { name: 'platform-connection', domain: 'core', handle: ({ nativeRequest, env }) => tryNativePlatformConnection(nativeRequest, env) },
  { name: 'marketplace', domain: 'core', handle: ({ nativeRequest, env }) => tryNativeMarketplace(nativeRequest, env) },
  { name: 'bokmoo-connect', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeBokmooConnect(nativeRequest, env) },
  { name: 'firepath-core', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeFirepathCore(nativeRequest, env) },
  { name: 'crosspilot-bridge', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeCrosspilotBridge(nativeRequest, env) },
  { name: 'game-stats', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeGameStats(nativeRequest, env) },
  { name: 'traffic', domain: 'embedded-plugin', handle: ({ nativeRequest, env, ctx }) => tryNativeTraffic(nativeRequest, env, (promise) => ctx.waitUntil(promise)) },
  { name: 'remoteradar-applications', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeRemoteRadarApplications(nativeRequest, env) },
  { name: 'wallet', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeWallet(nativeRequest, env) },
  { name: 'subscription', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeSubscription(nativeRequest, env) },
  { name: 'remoteradar-entitlements', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeRemoteRadarEntitlements(nativeRequest, env) },
  { name: 'remoteradar-smtp', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeRemoteRadarSmtp(nativeRequest, env) },
  { name: 'remoteradar-external-apply', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeRemoteRadarExternalApply(nativeRequest, env) },
  { name: 'shopper-account', domain: 'storefront', handle: ({ nativeRequest, env }) => tryNativeShopperAccount(nativeRequest, env) },
  { name: 'creator-crm', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryCreatorCrm(nativeRequest, env) },
  { name: 'affiliate', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeAffiliate(nativeRequest, env) },
  { name: 'esim-assets', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeEsimAssets(nativeRequest, env) },
  { name: 'esim-install-session', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeEsimInstallSession(nativeRequest, env) },
  { name: 'esim-packages', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeEsimPackages(nativeRequest, env) },
  { name: 'esim-package-switch', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeEsimPackageSwitch(nativeRequest, env) },
  { name: 'coupon', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeCoupon(nativeRequest, env, (productId) => loadProduct(productId, env)) },
  { name: 'video-ai', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeVideoAi(nativeRequest, env) },
  { name: 'imager-ai', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeImagerAi(nativeRequest, env) },
  { name: 'support-hub', domain: 'embedded-plugin', handle: ({ nativeRequest, env, ctx }) => tryNativeSupportHub(nativeRequest, env, (promise) => ctx.waitUntil(promise)) },
  { name: 'plugin-settings', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativePluginSettings(nativeRequest, env) },
  { name: 'platform-offers', domain: 'admin', handle: ({ nativeRequest }) => tryNativePlatformOffers(nativeRequest) },
  { name: 'integration-admin', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeIntegrationAdmin(nativeRequest, env) },
  { name: 'available-methods', domain: 'commerce', handle: ({ nativeRequest, env }) => tryNativeAvailableMethods(nativeRequest, env) },
  { name: 'odoo-catalog-sync', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeOdooCatalogSync(nativeRequest, env) },
  { name: 'admin-dashboard', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminDashboard(nativeRequest, env) },
  { name: 'admin-products', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminProducts(nativeRequest, env) },
  { name: 'admin-inventory', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminInventory(nativeRequest, env) },
  { name: 'admin-api-tokens', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminApiTokens(nativeRequest, env) },
  // Product search must precede the snapshot read path: without it,
  // `/api/v1/products/search` matches the products-ID snapshot pattern and
  // reports a missing snapshot instead of a filtered catalog.
  { name: 'products-search', domain: 'storefront', handle: ({ nativeRequest, env }) => tryNativeProductsSearch(nativeRequest, env) },
  { name: 'tool-discovery-trending', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeToolDirectoryTrending(nativeRequest, env) },
  { name: 'tool-discovery', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeToolDiscovery(nativeRequest, env) },
  {
    name: 'd1-snapshot-read',
    domain: 'storefront',
    handle: ({ nativeRequest, url, env, ctx }) => (isNativeRead(nativeRequest, url) ? serveNativeRead(url, env, ctx) : null),
  },

  // --- Storefront auth, commerce, and admin operations ---
  { name: 'postory-compat', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryPostoryCompat(nativeRequest, env) },
  {
    name: 'auth',
    domain: 'core',
    handle: ({ nativeRequest, env, ctx }) =>
      tryNativeAuth(nativeRequest, env, () => proxy(nativeRequest, env), (promise) => ctx.waitUntil(promise)),
  },
  { name: 'identity-login', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeIdentityLogin(nativeRequest, env) },
  {
    name: 'cart',
    domain: 'commerce',
    handle: ({ nativeRequest, env }) =>
      tryNativeCart(nativeRequest, env, (proxyRequest) => proxy(proxyRequest, env), (productId) => loadProduct(productId, env)),
  },
  { name: 'shipping', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeShipping(nativeRequest, env) },
  { name: 'shipment-read', domain: 'commerce', handle: ({ nativeRequest, env }) => tryNativeShipmentRead(nativeRequest, env) },
  { name: 'checkout', domain: 'commerce', handle: ({ nativeRequest, env }) => tryNativeCheckout(nativeRequest, env, (productId) => loadProduct(productId, env)) },
  { name: 'address-book', domain: 'storefront', handle: ({ nativeRequest, env }) => tryNativeAddressBook(nativeRequest, env) },
  { name: 'bokmoo-notifications', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeBokmooNotifications(nativeRequest, env) },
  { name: 'bokmoo-promotions', domain: 'embedded-product', handle: ({ nativeRequest, env }) => tryNativeBokmooPromotions(nativeRequest, env) },
  { name: 'i18n-plugin', domain: 'embedded-plugin', handle: ({ nativeRequest, env }) => tryNativeI18nPlugin(nativeRequest, env) },
  { name: 'i18n-locales', domain: 'storefront', handle: ({ nativeRequest, env }) => tryNativeI18nLocales(nativeRequest, env) },
  { name: 'plugin-orders', domain: 'commerce', handle: ({ nativeRequest, env }) => tryNativePluginOrders(nativeRequest, env) },
  { name: 'admin-orders', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminOrders(nativeRequest, env, (proxyRequest) => proxy(proxyRequest, env)) },
  { name: 'admin-writes', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminWrites(nativeRequest, env) },
  { name: 'admin-webhooks', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminWebhooks(nativeRequest, env) },
  { name: 'external-order-sync', domain: 'commerce', handle: ({ nativeRequest, env }) => tryNativeExternalOrderSync(nativeRequest, env) },
  { name: 'admin-esim-assets', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminEsimAssets(nativeRequest, env) },
  { name: 'admin-users', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminUsers(nativeRequest, env) },
  { name: 'admin-staff', domain: 'admin', handle: ({ nativeRequest, env }) => tryNativeAdminStaff(nativeRequest, env) },
  { name: 'order-read', domain: 'commerce', handle: ({ nativeRequest, env }) => tryNativeOrderRead(nativeRequest, env, (proxyRequest) => proxy(proxyRequest, env)) },
  { name: 'storefront-plugin-scripts', domain: 'storefront', handle: ({ nativeRequest, env }) => tryNativeStorefrontPluginScripts(nativeRequest, env) },

  // --- Compiled-in NativePluginModule hooks (always after core routes) ---
  {
    name: 'native-plugin-modules',
    domain: 'native-plugin-module',
    handle: ({ nativeRequest, env, ctx }) => tryNativePluginModuleRoutes(nativeRequest, env, (promise) => ctx.waitUntil(promise)),
  },
];

async function routeNativeRequest(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
  const nativeRequest = normalizePublicApiRequest(request);
  const url = new URL(nativeRequest.url);
  const response = await dispatchNativeRoute(NATIVE_ROUTE_HANDLERS, {
    request,
    nativeRequest,
    url,
    env,
    ctx,
  });
  if (response) return response;
  // Keep legacy /api/* callers on the normalized v1 contract when native
  // handling declines the request. The original path can hit an incompatible
  // fallback route and turn a normal auth failure into a Worker exception.
  return proxy(nativeRequest, env);
}

/**
 * Named scheduled jobs executed on each Cloudflare Worker cron trigger.
 *
 * Each job carries its own structured log key so adding or reordering jobs can
 * never silently shift observability labels.
 */
export const NATIVE_SCHEDULED_JOBS: readonly NamedScheduledJob<WorkerEnv>[] = [
  { name: 'checkout', run: (env) => processCheckoutOutbox(env) },
  { name: 'email', run: async (env) => {
    const result = await processNativeEmailOutbox(env);
    if (new Date().getUTCMinutes() === 0) {
      await env.DB.prepare(`UPDATE native_support_hub_conversations SET notify_email=NULL,notify_until=NULL WHERE notify_until <= ?1`).bind(new Date().toISOString()).run();
      await env.DB.prepare(`DELETE FROM native_email_outbox WHERE message_type='SUPPORT_REPLY' AND created_at < ?1`).bind(new Date(Date.now()-7*86400000).toISOString()).run();
    }
    return result;
  } },
  { name: 'odooCatalog', run: (env) => processScheduledOdooCatalogSync(env) },
  { name: 'bossCatalog', run: (env) => processScheduledBossCatalogSync(env) },
  { name: 'odooShipments', run: (env) => processNativeOdooShipmentPoll(env) },
  { name: 'domesticShipments', run: (env) => processNativeDomesticShipmentTracking(env) },
  { name: 'odooHandOvers', run: (env) => processNativeExternalOrderRetries(env) },
  { name: 'refundFollowUps', run: (env) => processNativePendingRefunds(env) },
  { name: 'jobs', run: (env) => processNativeJobsSync(env) },
  { name: 'walletReservations', run: (env) => expireNativeWalletReservations(env) },
  { name: 'currencyReservations', run: (env) => expireNativeCurrencyReservations(env) },
  { name: 'creditGrants', run: (env) => expireRemoteRadarCreditGrants(env) },
  { name: 'resumeExtraction', run: (env) => processPendingRemoteRadarResumeDocuments(env) },
  { name: 'videoTasks', run: (env) => processNativeVideoTasks(env) },
  { name: 'toolDiscovery', run: (env) => processScheduledToolDiscovery(env) },
  { name: 'staleReservations', run: (env) => releaseStaleInventoryReservations(env) },
  { name: 'bossOrders', run: (env) => syncBossOrderStatuses(env) },
  { name: 'bossOrderMails', run: (env) => catchUpEsimIssuedMails(env) },
  { name: 'gameStats', run: (env) => processNativeGameStats(env) },
  { name: 'pluginModules', run: (env) => runNativePluginModuleWork(env) },
];

export default {
  async fetch(request: Request, env: WorkerEnv, ctx: ExecutionContext): Promise<Response> {
    try {
      const response = await routeNativeRequest(request, env, ctx);
      if (response.status >= 500) {
        ctx.waitUntil(captureNativeError(env, {
          message: `Upstream responded ${response.status} for ${request.method} ${new URL(request.url).pathname}`,
          path: new URL(request.url).pathname,
          method: request.method,
          statusCode: response.status,
          userAgent: request.headers.get('user-agent'),
          ip: request.headers.get('cf-connecting-ip'),
        }));
      }
      return response;
    } catch (error) {
      ctx.waitUntil(captureNativeError(env, {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : null,
        path: new URL(request.url).pathname,
        method: request.method,
        statusCode: 500,
        userAgent: request.headers.get('user-agent'),
        ip: request.headers.get('cf-connecting-ip'),
      }));
      throw error;
    }
  },
  async scheduled(_controller: ScheduledController, env: WorkerEnv): Promise<void> {
    const results = await runNamedScheduledJobs(NATIVE_SCHEDULED_JOBS, env);
    console.log(JSON.stringify({
      message: 'native scheduled work processed',
      ...results,
    }));
  },
} satisfies ExportedHandler<WorkerEnv>;
