// i18n plugin locale refresh — BCP-47 script tags

/**
 * Unified Proxy Utilities for Next.js 16
 *
 * Provides shared proxy logic for shop and admin frontends.
 * Following Next.js 16 best practices:
 * - proxy.ts replaces middleware.ts (file convention change)
 * - proxy runs on Node.js runtime (not Edge)
 * - proxy should only handle network boundary concerns: rewrite/redirect/headers
 *
 * @see https://nextjs.org/docs/app/api-reference/file-conventions/proxy
 */

import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

// ============================================================================
// Types
// ============================================================================

export type ProxyTarget = 'shop' | 'admin';

export interface ActiveThemeInfo {
  type: 'pack' | 'app';
  baseUrl?: string;
  slug?: string;
}

export interface ProxyConfig {
  /** Target frontend: 'shop' or 'admin' */
  target: ProxyTarget;
  /** Default locale for redirects */
  defaultLocale: string;
  /** Supported locales */
  locales: readonly string[];
}

// ============================================================================
// Constants
// ============================================================================

/**
 * Paths that should NEVER be forwarded to Theme App
 * These are handled by next.config.js rewrites to Core API
 */
const NEVER_FORWARD_PREFIXES = ['/api/', '/plugins/', '/extensions/', '/uploads/', '/theme-app/'];
const DEFAULT_THEME_APP_PROXY_TIMEOUT_MS = 1000;

function isThemeAppProxyDisabled(): boolean {
  const value = process.env.THEME_APP_PROXY_DISABLED?.toLowerCase();
  return value === '1' || value === 'true';
}

function resolveThemeAppProxyTimeoutMs(): number {
  const rawValue = process.env.THEME_APP_PROXY_TIMEOUT_MS;
  if (!rawValue) {
    return DEFAULT_THEME_APP_PROXY_TIMEOUT_MS;
  }

  const parsedValue = Number.parseInt(rawValue, 10);
  if (!Number.isFinite(parsedValue) || parsedValue <= 0) {
    return DEFAULT_THEME_APP_PROXY_TIMEOUT_MS;
  }

  return parsedValue;
}

async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(input, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }
}

// ============================================================================
// Path Utilities
// ============================================================================

/**
 * Check if path should never be forwarded to Theme App
 * These paths are always handled by Core API via next.config.js rewrites
 */
export function shouldNeverForward(pathname: string): boolean {
  return NEVER_FORWARD_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/**
 * Check if pathname has a locale prefix
 */
export function getLocaleFromPathname(
  pathname: string,
  locales: readonly string[]
): string | undefined {
  const segments = pathname.split('/').filter(Boolean);
  const firstSegment = segments[0];

  if (firstSegment && locales.includes(firstSegment)) {
    return firstSegment;
  }

  return undefined;
}

/**
 * Locale preference cookie (Next.js i18n convention). Represents an explicit
 * visitor choice (language switcher) and is honored before Accept-Language
 * detection. The middleware never sets it: passive browsing must keep
 * following the system language, so only the storefront switcher writes it.
 */
export const LOCALE_COOKIE = 'NEXT_LOCALE';

/**
 * Match the visitor's preferred locale from an Accept-Language header.
 * Exact tag match first ('en-US' → 'en'), then base-language match
 * ('zh-CN' → 'zh-Hant' when that is the supported Chinese locale).
 * Returns undefined when nothing matches (caller falls back to default).
 */
export function matchLocaleFromAcceptLanguage(
  acceptLanguage: string | null | undefined,
  locales: readonly string[]
): string | undefined {
  if (!acceptLanguage) return undefined;

  const candidates = acceptLanguage
    .split(',')
    .map((part) => {
      const segments = part.trim().split(';');
      const tag = (segments[0] ?? '').trim();
      const qParam = segments.find((segment) => segment.trim().startsWith('q='));
      const q = qParam ? Number.parseFloat(qParam.split('=')[1] ?? '') : 1;
      return { tag, q: Number.isFinite(q) ? q : 0 };
    })
    .filter((candidate) => candidate.tag.length > 0)
    .sort((a, b) => b.q - a.q);

  // Region-subtag preferences for languages the store may carry in more
  // than one variant (Simplified vs Traditional Chinese).
  const REGION_LOCALE_PREFERENCE: Record<string, string> = {
    'zh-cn': 'zh-Hans',
    'zh-sg': 'zh-Hans',
    'zh-my': 'zh-Hans',
    'zh-tw': 'zh-Hant',
    'zh-hk': 'zh-Hant',
    'zh-mo': 'zh-Hant',
  };

  for (const { tag } of candidates) {
    const lower = tag.toLowerCase();
    const exact = locales.find((locale) => locale.toLowerCase() === lower);
    if (exact) return exact;
    // Script/region prefix match on a subtag boundary (e.g. Safari/iOS
    // 'zh-Hans-CN' → 'zh-Hans', 'zh-Hant-TW' → 'zh-Hant', 'en-US' → 'en'),
    // preferring the most specific supported tag.
    const prefixMatch = locales
      .filter((locale) => lower.startsWith(`${locale.toLowerCase()}-`))
      .sort((a, b) => b.length - a.length)[0];
    if (prefixMatch) return prefixMatch;
    const base = lower.split('-')[0];
    const baseMatches = locales.filter((locale) => locale.toLowerCase().split('-')[0] === base);
    if (baseMatches.length === 0) continue;
    if (baseMatches.length === 1) return baseMatches[0];
    // Multiple variants of the same language: let the visitor's region pick
    // (zh-CN → zh-Hans, zh-TW → zh-Hant); bare tags take the store's order.
    const preferred = REGION_LOCALE_PREFERENCE[lower];
    const preferredMatch = baseMatches.find((locale) => locale.toLowerCase() === preferred?.toLowerCase());
    return preferredMatch ?? baseMatches[0];
  }

  return undefined;
}

/**
 * Check if pathname should skip locale handling
 * (static files, Next.js internals, etc.)
 */
export function shouldSkipLocaleHandling(pathname: string): boolean {
  // Skip API routes (already excluded by matcher, but double-check)
  if (pathname.startsWith('/api/')) {
    return true;
  }

  // Skip Next.js internals
  if (pathname.startsWith('/_next/')) {
    return true;
  }

  // Skip static file extensions
  const staticExtensions = [
    '.ico', '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp',
    '.css', '.js', '.json', '.xml', '.txt', '.pdf', '.sh', '.yml', '.yaml',
    '.woff', '.woff2', '.ttf', '.eot',
    '.apk',
  ];

  if (staticExtensions.some((ext) => pathname.endsWith(ext))) {
    return true;
  }

  // Skip common static files
  if (['/manifest.json', '/robots.txt', '/sitemap.xml'].includes(pathname)) {
    return true;
  }

  return false;
}

// ============================================================================
// Theme App Proxy
// ============================================================================

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '');
}

/**
 * Fetch active theme info from Core API
 *
 * Prefers the internal API service URL (API_SERVICE_URL) — server-side
 * fetches must not round-trip through the public host. Falls back to the
 * incoming request origin when no internal URL is configured.
 *
 * @param request - The incoming request (origin fallback)
 * @param target - 'shop' or 'admin'
 * @returns Active theme info or null if unavailable
 */
export async function getActiveThemeInfo(
  request: NextRequest,
  target: ProxyTarget
): Promise<ActiveThemeInfo | null> {
  if (isThemeAppProxyDisabled()) {
    return null;
  }

  try {
    const apiServiceUrl = process.env.API_SERVICE_URL;
    const apiOrigin = apiServiceUrl
      ? stripTrailingSlashes(apiServiceUrl)
      : request.nextUrl.origin;
    const apiUrl = new URL(`/api/themes/active?target=${target}`, apiOrigin);

    const response = await fetchWithTimeout(apiUrl.toString(), {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
    }, resolveThemeAppProxyTimeoutMs());

    if (!response.ok) {
      return null;
    }

    const result = await response.json();
    const data = result.data || result;

    const themeInfo: ActiveThemeInfo = {
      type: data.type || 'pack',
      baseUrl: data.baseUrl,
      slug: data.slug,
    };

    return themeInfo;
  } catch (error) {
    return null;
  }
}

/**
 * Handle Theme App forwarding if active theme is type='app'
 *
 * Instead of directly rewriting to the Theme App's baseUrl (which is 127.0.0.1:port
 * and not reachable from the frontend), we rewrite to the Theme App Gateway on the
 * Core API server. The gateway then proxies the request to the actual Theme App.
 *
 * Flow:
 * 1. Frontend request: GET /products/123
 * 2. Proxy rewrites to: /theme-app/{target}/{slug}/products/123 (same origin)
 * 3. next.config.js rewrites to: {API_SERVICE_URL}/theme-app/{target}/{slug}/products/123
 * 4. API Gateway proxies to: http://127.0.0.1:{port}/products/123
 *
 * This solves the network topology problem where the Theme App runs on the API server's
 * localhost, which is not reachable from frontend containers/processes.
 *
 * @param request - The incoming request
 * @param target - 'shop' or 'admin'
 * @returns NextResponse.rewrite() if forwarding, null otherwise
 */
export async function handleThemeAppProxy(
  request: NextRequest,
  target: ProxyTarget
): Promise<NextResponse | null> {
  const activeTheme = await getActiveThemeInfo(request, target);

  if (activeTheme?.type === 'app' && activeTheme.slug) {
    const { pathname, search } = request.nextUrl;

    // Build gateway URL: /theme-app/{target}/{slug}{pathname}{search}
    // This will be further rewritten by next.config.js to the API server
    const gatewayPath = `/theme-app/${target}/${activeTheme.slug}${pathname}${search}`;
    const targetUrl = new URL(gatewayPath, request.nextUrl.origin);

    // Use rewrite to proxy through the Theme App Gateway
    return NextResponse.rewrite(targetUrl);
  }

  return null;
}

// ============================================================================
// Locale Redirect
// ============================================================================

/**
 * Handle locale redirect if pathname doesn't have a locale prefix
 *
 * @param request - The incoming request
 * @param config - Proxy configuration
 * @returns NextResponse.redirect() if redirect needed, null otherwise
 */
export function handleLocaleRedirect(
  request: NextRequest,
  config: ProxyConfig
): NextResponse | null {
  const { pathname } = request.nextUrl;

  // Skip locale handling for paths that don't need it
  if (shouldSkipLocaleHandling(pathname)) {
    return null;
  }

  // Check if pathname already has a locale
  const pathnameLocale = getLocaleFromPathname(pathname, config.locales);

  if (pathnameLocale) {
    // Locale exists: pass through (no cookie — passive browsing follows the
    // system language; only an explicit switcher choice writes the cookie)
    return null;
  }

  // 1. Explicit visitor choice wins over detection
  const cookieLocale = request.cookies.get(LOCALE_COOKIE)?.value;
  if (cookieLocale && config.locales.includes(cookieLocale)) {
    const url = request.nextUrl.clone();
    url.pathname = `/${cookieLocale}${pathname === '/' ? '' : pathname}`;
    return NextResponse.redirect(url);
  }

  // 2. First visit: adapt to the visitor's system/browser language
  // (redirect only — detection must not persist, so a later change of the
  // system language is still honored)
  const detectedLocale = matchLocaleFromAcceptLanguage(
    request.headers.get('accept-language'),
    config.locales
  );
  if (detectedLocale) {
    const url = request.nextUrl.clone();
    url.pathname = `/${detectedLocale}${pathname === '/' ? '' : pathname}`;
    return NextResponse.redirect(url);
  }

  // 3. No preference signal: fall back to the configured default locale
  const url = request.nextUrl.clone();
  url.pathname = `/${config.defaultLocale}${pathname === '/' ? '' : pathname}`;

  return NextResponse.redirect(url);
}

// ============================================================================
// Unified Proxy Handler
// ============================================================================

/**
 * Create a unified proxy handler for Next.js 16
 *
 * Priority order:
 * 1. Bypass paths (never forward to Theme App)
 * 2. Theme App forwarding (if type='app')
 * 3. Locale redirect (if no locale prefix)
 * 4. Pass through (NextResponse.next())
 *
 * @param config - Proxy configuration
 * @returns Proxy handler function
 */
export function createProxyHandler(config: ProxyConfig) {
  return async function proxy(request: NextRequest): Promise<NextResponse> {
    const { pathname } = request.nextUrl;
    
    // Step 1: Never forward certain paths (handled by Core API)
    // Note: These are also excluded by matcher, but we double-check
    if (shouldNeverForward(pathname)) {
      return NextResponse.next();
    }

    // Step 2: Check if Theme App mode is active
    const themeAppResponse = await handleThemeAppProxy(request, config.target);
    if (themeAppResponse) {
      return themeAppResponse;
    }

    // Step 3: Handle locale redirect (only in Theme Pack mode)
    const localeRedirectResponse = handleLocaleRedirect(request, config);
    if (localeRedirectResponse) {
      return localeRedirectResponse;
    }

    // Step 4: Pass through (no cookie — browsing a locale-prefixed URL is not
    // an explicit choice; only the storefront switcher persists NEXT_LOCALE)
    return NextResponse.next();
  };
}

// ============================================================================
// Matcher Configuration
// ============================================================================

/**
 * Unified matcher configuration for proxy.ts
 *
 * IMPORTANT: This matcher MUST NOT exclude /_next/* because Theme App mode
 * needs to forward static resources to the Theme App server.
 *
 * Excluded paths:
 * - /api/* - Core API routes (prevents infinite loop, handled by rewrites)
 * - /extensions/* - Extension static files (handled by rewrites)
 * - /uploads/* - Upload files (handled by rewrites)
 * - /theme-app/* - Theme App Gateway (handled by rewrites, prevents infinite loop)
 * - favicon.ico - Browser default request
 */
export const UNIFIED_PROXY_MATCHER = [
  '/((?!api/|extensions/|uploads/|theme-app/|favicon.ico).*)',
];
