// i18n plugin locale refresh — BCP-47 script tags

/**
 * Shop Application Middleware
 *
 * Handles:
 * 1. Theme App forwarding (L4): When activeTheme.type === 'app', proxy all requests to Theme App
 * 2. Locale-based routing: Redirects requests without locale prefix to /{locale}/...
 *
 * Priority: Theme App forwarding > Locale redirect > Pass through
 */

import { DEFAULT_LOCALE, isSupportedLocale } from 'shared/src/i18n';
import { createProxyHandler, shouldSkipLocaleHandling, type ProxyConfig } from 'shared/src/proxy';
import { NextResponse } from 'next/server';
import { storeDefaultLocale, storeLocales, unofferedLocaleTarget } from '@/lib/store-locales';
import { STOREFRONT_LOCALE_HEADER, requestLocale } from '@/lib/storefront-locale';
import { reportCrawlerPageRequest } from '@/lib/traffic-crawlers';
import { legacyRedirectTarget, parseLegacyRedirectRules, type LegacyRedirectRule } from '@/lib/legacy-redirects';
import {
  buildRedirectTarget,
  countRedirectHit,
  fetchStorefrontRedirects,
  isRedirectCandidate,
  matchStorefrontRedirect,
  type StorefrontRedirect,
  type RedirectSurface,
} from '@/lib/seo/redirects';

/**
 * Shop proxy configuration
 */
const shopProxyConfig: ProxyConfig = {
  target: 'shop',
  defaultLocale: storeDefaultLocale(),
  locales: storeLocales(),
};

/**
 * Retired URL shapes (SHOP_LEGACY_REDIRECTS), parsed on first use. The rules
 * are read inside the request so a deployment var that reaches process.env
 * with the request context is seen; an unset var is simply re-read.
 */
let legacyRules: LegacyRedirectRule[] | null = null;
function currentLegacyRules(): LegacyRedirectRule[] {
  if (legacyRules) return legacyRules;
  const raw = process.env.SHOP_LEGACY_REDIRECTS;
  if (!raw) return [];
  legacyRules = parseLegacyRedirectRules(raw);
  return legacyRules;
}

/**
 * Storefront SEO redirects (admin-configured 301/302/307/308 mappings).
 *
 * The redirect list is read from the runtime-local SEO surface on a TTL
 * (per isolate): a cold cache awaits the fetch once, then the list is
 * served from memory and refreshed in the background when stale — matching
 * paths must not pay a per-request lookup. When no surface answers
 * (plugin/alias not deployed) the list stays empty and every request
 * passes through unchanged.
 */
const SEO_REDIRECTS_TTL_MS = 5 * 60 * 1000;
let seoRedirects: { items: StorefrontRedirect[]; surface: RedirectSurface | null; refreshedAt: number } | null = null;
let seoRedirectsRefresh: Promise<void> | null = null;

async function ensureSeoRedirects(origin: string): Promise<void> {
  const now = Date.now();
  if (seoRedirects && now - seoRedirects.refreshedAt < SEO_REDIRECTS_TTL_MS) return;
  if (seoRedirects && seoRedirectsRefresh) return; // Stale but already refreshing.
  if (!seoRedirects) {
    try {
      const result = await fetchStorefrontRedirects(origin);
      seoRedirects = { ...result, refreshedAt: Date.now() };
    } catch {
      seoRedirects = { items: [], surface: null, refreshedAt: Date.now() };
    }
    return;
  }
  if (!seoRedirectsRefresh) {
    seoRedirectsRefresh = fetchStorefrontRedirects(origin)
      .then((result) => {
        seoRedirects = { ...result, refreshedAt: Date.now() };
      })
      .catch(() => {
        // Keep serving the stale list.
      })
      .finally(() => {
        seoRedirectsRefresh = null;
      });
  }
}

/**
 * Shop middleware handler
 *
 * Request flow:
 * 1. A Core API path (/api/*, /plugins/*, /extensions/*, /uploads/*) goes on to
 *    the rewrite rules with the visitor's address and country added
 * 2. Check if Theme App mode is active -> rewrite to Theme App Gateway
 * 3. Handle locale redirect if no locale prefix
 * 4. Pass through
 */
const baseProxy = createProxyHandler(shopProxyConfig);
type ProxyRequest = Parameters<typeof baseProxy>[0];

/**
 * Locale list sourced from the Store Localization (i18n) plugin.
 *
 * The plugin's `i18n_locales` table is the source of truth for which
 * languages a store offers. On a cold isolate the first page request awaits
 * the lookup once (with a short timeout) so first-visit Accept-Language
 * detection sees the store's enabled locales immediately; thereafter the list
 * is served from memory on a 5-minute TTL and refreshed in the background
 * when stale. Falls back to the deployment var, then to the framework list.
 */
const PLUGIN_LOCALES_TTL_MS = 5 * 60 * 1000;
const PLUGIN_LOCALES_ERROR_TTL_MS = 60 * 1000;
const PLUGIN_LOCALES_TIMEOUT_MS = 1500;

interface PluginLocalesState {
  locales: readonly string[] | null;
  defaultLocale: string | null;
  refreshedAt: number;
  ttlMs: number;
}

let pluginLocalesState: PluginLocalesState | null = null;
let pluginLocalesRefresh: Promise<void> | null = null;

async function fetchPluginLocales(request: ProxyRequest): Promise<{
  locales: readonly string[];
  defaultLocale: string;
} | null> {
  // Prefer direct Core API origin when available so the lookup does not
  // round-trip through the storefront worker; fall back to same-origin when
  // the middleware runtime does not expose API_SERVICE_URL.
  const apiOrigin = process.env.API_SERVICE_URL?.trim().replace(/\/+$/, '') || request.nextUrl.origin;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PLUGIN_LOCALES_TIMEOUT_MS);
  try {
    const response = await fetch(`${apiOrigin}/api/v1/plugins/i18n/store/locales`, {
      cache: 'no-store',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    const body = (await response.json()) as {
      data?: {
        items?: Array<{ locale?: unknown; isEnabled?: unknown; isDefault?: unknown }>;
      };
    };
    const items = body?.data?.items;
    if (!Array.isArray(items)) return null;
    const enabledItems = items.filter(
      (item): item is { locale: string; isEnabled?: boolean; isDefault?: boolean } =>
        item.isEnabled !== false && typeof item.locale === 'string' && isSupportedLocale(item.locale),
    );
    const locales = enabledItems.map((item) => item.locale);
    if (locales.length === 0) return null;
    const explicitDefault = enabledItems.find((item) => item.isDefault === true)?.locale;
    return {
      locales,
      defaultLocale: explicitDefault ?? storeDefaultLocale(locales),
    };
  } catch {
    // Plugin unavailable (not installed / timeout / DB error): keep the current list.
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function applyPluginLocales(result: { locales: readonly string[]; defaultLocale: string } | null): void {
  if (result) {
    shopProxyConfig.locales = result.locales;
    shopProxyConfig.defaultLocale = result.defaultLocale;
    pluginLocalesState = {
      locales: result.locales,
      defaultLocale: result.defaultLocale,
      refreshedAt: Date.now(),
      ttlMs: PLUGIN_LOCALES_TTL_MS,
    };
    return;
  }
  pluginLocalesState = {
    locales: pluginLocalesState?.locales ?? null,
    defaultLocale: pluginLocalesState?.defaultLocale ?? null,
    refreshedAt: Date.now(),
    ttlMs: PLUGIN_LOCALES_ERROR_TTL_MS,
  };
}

async function ensurePluginLocales(request: ProxyRequest): Promise<void> {
  const now = Date.now();
  if (pluginLocalesState && now - pluginLocalesState.refreshedAt < pluginLocalesState.ttlMs) return;
  if (pluginLocalesState && pluginLocalesRefresh) return;
  if (!pluginLocalesState) {
    if (!pluginLocalesRefresh) {
      pluginLocalesRefresh = fetchPluginLocales(request)
        .then(applyPluginLocales)
        .finally(() => {
          pluginLocalesRefresh = null;
        });
    }
    await pluginLocalesRefresh;
    return;
  }
  if (!pluginLocalesRefresh) {
    pluginLocalesRefresh = fetchPluginLocales(request)
      .then(applyPluginLocales)
      .finally(() => {
        pluginLocalesRefresh = null;
      });
  }
}

export function resetPluginLocalesForTest(): void {
  pluginLocalesState = null;
  pluginLocalesRefresh = null;
  shopProxyConfig.locales = storeLocales();
  shopProxyConfig.defaultLocale = storeDefaultLocale(shopProxyConfig.locales);
}


function isInstallRootRequest(request: ProxyRequest): boolean {
  const host = request.headers.get('host')?.split(':')[0]?.toLowerCase();
  const pathname = request.nextUrl.pathname;

  if (host !== 'get.jiffoo.com') {
    return false;
  }

  return pathname === '/' || pathname === `/${DEFAULT_LOCALE}`;
}

function isOfficialArtifactRequest(request: ProxyRequest): boolean {
  const host = request.headers.get('host')?.split(':')[0]?.toLowerCase();
  return host === 'get.jiffoo.com' && request.nextUrl.pathname.startsWith('/official-artifacts/');
}

export function officialArtifactRedirect(request: ProxyRequest): NextResponse | null {
  if (!isOfficialArtifactRequest(request)) return null;
  const target = new URL(`https://artifacts.jiffoo.com${request.nextUrl.pathname}`);
  target.search = request.nextUrl.search;
  return NextResponse.redirect(target, 307);
}

/**
 * A URL in a language this store does not offer (`/en/games` on a zh-Hans
 * store) answers in the store's default language — or, for a retired URL under
 * that language, at its new address in one hop. Only the retired address moves
 * permanently: the store's language list can change, so a language fallback
 * must not be cached as final.
 */
export function localeFallbackRedirect(
  request: ProxyRequest,
  locales: readonly string[],
  defaultLocale: string,
  rules: LegacyRedirectRule[],
): NextResponse | null {
  const fallback = unofferedLocaleTarget(request.nextUrl.pathname, locales, defaultLocale, rules);
  if (!fallback) return null;
  const target = new URL(fallback.path, request.nextUrl.origin);
  // The request's own query rides along; a rule's query stays on the target.
  for (const [key, value] of request.nextUrl.searchParams) target.searchParams.append(key, value);
  return NextResponse.redirect(target, fallback.permanent ? 301 : undefined);
}

/**
 * Paths the rewrite rules hand to the Core API (`/api`, `/plugins`,
 * `/extensions`, `/uploads` in next.config).
 */
const CORE_API_PREFIXES = ['/api/', '/plugins/', '/extensions/', '/uploads/'];

/**
 * The Core API tells visitors apart by the address this worker saw. On a
 * storefront whose entry is this Next worker, these paths reach the Core API
 * through the rewrite rules, and the hop between Workers replaces Cloudflare's
 * own address headers with one shared placeholder: every visitor would count
 * as the same address. The address and the country therefore travel under
 * names of our own — the same two the worker entry's API proxy sets where that
 * entry is deployed. Without Cloudflare's headers (local development) nothing
 * is added.
 */
export function coreApiAddressForward(request: ProxyRequest): NextResponse | null {
  const pathname = request.nextUrl.pathname;
  if (!CORE_API_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return null;
  const requestHeaders = new Headers(request.headers);
  const address = request.headers.get('cf-connecting-ip');
  const country = request.headers.get('cf-ipcountry');
  if (address) requestHeaders.set('x-jiffoo-client-ip', address);
  if (country) requestHeaders.set('x-jiffoo-client-country', country);
  return NextResponse.next({ request: { headers: requestHeaders } });
}

export async function middleware(request: ProxyRequest) {
  if (process.env.JIFFOO_DEPLOYMENT === 'self-hosted' &&
      (request.nextUrl.pathname === '/bff' || request.nextUrl.pathname.startsWith('/bff/') ||
        /^\/r\/[^/]+\/[^/]+\/?$/.test(request.nextUrl.pathname))) {
    return NextResponse.next();
  }
  // A Core API path goes on to the rewrite rules at once: no redirect, no
  // lookup, no fetch of its own.
  const forwarded = coreApiAddressForward(request);
  if (forwarded) return forwarded;

  // A page request that did not come from a browser is told to the Core API,
  // which alone decides whether it is worth a row (see lib/traffic-crawlers).
  // Nothing about it is awaited here.
  reportCrawlerPageRequest({
    method: request.method,
    url: request.nextUrl,
    userAgent: request.headers.get('user-agent') ?? '',
    rsc: request.headers.get('rsc'),
  });

  const artifactRedirect = officialArtifactRedirect(request);
  if (artifactRedirect) return artifactRedirect;

  if (isInstallRootRequest(request)) {
    return NextResponse.redirect(new URL('/install.sh', request.url));
  }

  // Refresh the store's enabled locale list from the Store Localization (i18n)
  // plugin before any locale-dependent redirect or negotiation runs.
  if (!shouldSkipLocaleHandling(request.nextUrl.pathname)) {
    await ensurePluginLocales(request);
  }

  // Retired URL shapes are answered with one 301 to their localized page,
  // ahead of the locale redirect and of the exact-match redirect store.
  if (request.method === 'GET' || request.method === 'HEAD') {
    const legacy = legacyRedirectTarget(currentLegacyRules(), request.nextUrl.pathname, shopProxyConfig.defaultLocale);
    if (legacy) {
      const target = new URL(legacy, request.nextUrl.origin);
      for (const [key, value] of request.nextUrl.searchParams) target.searchParams.append(key, value);
      return NextResponse.redirect(target, 301);
    }
  }

  // Storefront SEO redirects run ahead of the locale redirect: a legacy URL
  // must land on its configured target, not on a locale-prefixed 404.
  if (isRedirectCandidate(request.nextUrl.pathname, request.method)) {
    const origin = request.nextUrl.origin;
    await ensureSeoRedirects(origin);
    const list = seoRedirects?.items ?? [];
    if (list.length > 0) {
      const match = matchStorefrontRedirect(list, request.nextUrl.pathname);
      if (match && seoRedirects?.surface) {
        void countRedirectHit(origin, seoRedirects.surface, request.nextUrl.pathname);
        const target = buildRedirectTarget(match, request.nextUrl.search, origin);
        return NextResponse.redirect(target, match.statusCode as 301 | 302 | 307 | 308);
      }
    }
  }

  // A URL in a language this store does not offer (`/en/games` on a zh-Hans
  // store) is answered in the store's default language. It follows the locale
  // redirect's status on purpose: the store's language list can change, so
  // the answer must not be cached as permanent.
  if (request.method === 'GET' || request.method === 'HEAD') {
    const fallback = localeFallbackRedirect(request, shopProxyConfig.locales, shopProxyConfig.defaultLocale, currentLegacyRules());
    if (fallback) return fallback;
  }

  const response = await baseProxy(request);
  // Next.js marks a pass-through with `x-middleware-next: 1` (not "yes": compared wrongly, the
  // language below never reached the root layout and every page was served as lang="en").
  if (response.headers.get('x-middleware-next') !== '1') return response;
  // The root layout reads the page's language off the request; it sits above
  // the [locale] segment and cannot take it from params.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(
    STOREFRONT_LOCALE_HEADER,
    requestLocale(request.nextUrl.pathname, shopProxyConfig.locales, shopProxyConfig.defaultLocale),
  );
  return NextResponse.next({ request: { headers: requestHeaders } });
}

/**
 * Matcher configuration
 *
 * IMPORTANT: This matcher MUST NOT exclude /_next/* because Theme App mode
 * needs to forward static resources to the Theme App server.
 *
 * The Core API paths (/api, /plugins, /extensions, /uploads) go through the
 * middleware for one thing only: the visitor's address and country are added
 * to the request before the rewrite rules forward it (see
 * coreApiAddressForward). Nothing else runs for them.
 *
 * Excluded paths:
 * - /media/* - Core API media (proxied by app/media route handler; the locale
 *   redirect must not prefix it, the path has no route in the shop app)
 * - /theme-app/* - Theme App Gateway (prevents infinite loop)
 * - favicon.ico - Browser default request
 *
 * NOTE: Next.js requires matcher to be a static literal, cannot be imported.
 */
export const config = {
  matcher: ['/((?!media/|theme-app/|favicon.ico).*)'],
};
