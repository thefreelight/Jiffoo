import { NextResponse, type NextRequest } from 'next/server';
import { shopApi } from '@/lib/core-transport';
import { classifyAvailability, type ShopAvailability } from '@/lib/availability';
import { coreAuthRejection, safeCoreFailure } from '@/lib/core-errors';
import { randomBytes } from 'node:crypto';
import { IDENTITY_BINDING_COOKIE, IDENTITY_BINDING_SECONDS, identityStartPath, identityConnectionPath } from '@/lib/social-auth';
import { GUEST_ACCESS_COOKIE, GUEST_SESSION_COOKIE, guestCookie } from '@/lib/guest-contract';
import {
  ACCESS_COOKIE, REFRESH_COOKIE, REFRESH_SECONDS, ORIGIN_ERROR,
  allowedBffRoute, cookieOptions, digitalDeliveryPath, stripTokens,
  PURCHASE_ORIGIN_COOKIE, purchaseOriginId,
} from '@/lib/auth-contract';

type Tokens = { access_token: string; refresh_token: string; expires_in: number };
type PasswordTokens = Omit<Tokens, 'expires_in'>;
type Params = { params: Promise<{ path: string[] }> };
function validTokens(value: unknown): value is Tokens {
  if (!value || typeof value !== 'object') return false;
  const tokens = value as Record<string, unknown>;
  return typeof tokens.access_token === 'string' && tokens.access_token.length > 0 &&
    typeof tokens.refresh_token === 'string' && tokens.refresh_token.length > 0 &&
    typeof tokens.expires_in === 'number' && Number.isInteger(tokens.expires_in) && tokens.expires_in > 0;
}

function storefrontOrigin(): string {
  return new URL(process.env.STOREFRONT_URL!).origin;
}

function setTokens(response: NextResponse, tokens: Tokens) {
  response.cookies.set(ACCESS_COOKIE, tokens.access_token, cookieOptions(storefrontOrigin(), tokens.expires_in));
  response.cookies.set(REFRESH_COOKIE, tokens.refresh_token, cookieOptions(storefrontOrigin(), REFRESH_SECONDS));
}

function clearTokens(response: NextResponse) {
  response.cookies.set(ACCESS_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
  response.cookies.set(REFRESH_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
  response.cookies.set(PURCHASE_ORIGIN_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
  response.cookies.set(IDENTITY_BINDING_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
}

function unavailableResponse(error: ShopAvailability): NextResponse {
  return NextResponse.json({ success: false, error: { code: error.code, message: 'Please try again later', details: { retryAt: error.retryAt, retryAfter: error.retryAfter() } } }, {
    status: error.status, headers: { 'Retry-After': String(error.retryAfter()), 'Cache-Control': 'no-store' },
  });
}

async function handle(request: NextRequest, { params }: Params): Promise<NextResponse> {
  if (request.headers.get('origin') === 'null' ||
    (request.method !== 'GET' && request.headers.get('origin') !== storefrontOrigin())) {
    return NextResponse.json({ success: false, error: { code: ORIGIN_ERROR, message: 'Invalid request origin' } }, { status: 403 });
  }
  const path = `/${(await params).path.join('/')}`;
  if (!allowedBffRoute(request.method, path)) return NextResponse.json({ success: false, error: { code: 'NOT_FOUND' } }, { status: 404 });
  const guestCartRead = path === '/cart' && request.method === 'GET' && request.nextUrl.searchParams.get('owner') === 'guest';
  const guestPayment = path.startsWith('/payments/') && request.nextUrl.searchParams.get('owner') === 'guest';
  const digitalDelivery = digitalDeliveryPath(path);
  const guestDelivery = digitalDelivery && request.nextUrl.searchParams.get('owner') === 'guest';
  if (digitalDelivery && request.nextUrl.search && request.nextUrl.search !== '?owner=guest') {
    return NextResponse.json({ success: false, error: { code: 'INVALID_DELIVERY_REQUEST' } }, { status: 400 });
  }
  const upstreamPath = guestCartRead || guestPayment || digitalDelivery ? path : `${path}${request.nextUrl.search}`;
  const payload = request.method === 'GET' ? undefined : await request.text();
  const init: RequestInit = { method: request.method, ...(payload ? { body: payload, headers: { 'Content-Type': 'application/json' } } : {}) };
  const passkey = path.startsWith('/auth/passkeys/');
  const passkeyLogin = path.startsWith('/auth/passkeys/login/');
  const passkeyVerified = path === '/auth/passkeys/login/verify';
  if (passkey) {
    try {
      const data = JSON.parse(payload || '{}') as unknown;
      if (!data || typeof data !== 'object' || Array.isArray(data) || request.nextUrl.search) throw new Error('Invalid body');
      init.body = JSON.stringify({ ...data, surface: 'shop' });
      init.headers = { 'Content-Type': 'application/json', Origin: storefrontOrigin() };
    } catch {
      return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR' } }, { status: 400 });
    }
  }
  const guestCheckout = guestCookie(GUEST_SESSION_COOKIE, request.cookies.get(GUEST_SESSION_COOKIE)?.value);
  const guestOrder = guestCookie(GUEST_ACCESS_COOKIE, request.cookies.get(GUEST_ACCESS_COOKIE)?.value);
  const guestOnly = guestCartRead || guestPayment || guestDelivery || path.startsWith('/checkout/guest/') || path.endsWith('/guest');
  const cartRoute = path === '/cart' || path.startsWith('/cart/');
  const quoteRoute = path.startsWith('/checkout/') && !path.startsWith('/checkout/guest/');
  const paymentRoute = path.startsWith('/payments/');
  const addressRoute = path === '/account/addresses' || path.startsWith('/account/addresses/');
  const phase4 = guestOnly || cartRoute || quoteRoute || paymentRoute || addressRoute || digitalDelivery || path.endsWith('/claim');
  let quoteOrigin: unknown;
  let confirmedQuoteId: unknown;
  if (request.method === 'POST' && (path === '/checkout/quotes' || path === '/checkout/confirm')) {
    try {
      const fields = JSON.parse(payload || '{}');
      if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('Invalid checkout body');
      delete fields.attributionToken;
      if (path === '/checkout/quotes') {
        quoteOrigin = fields.pluginPurchaseOriginId;
        // The browser never chooses the attribution token. Core verifies the
        // signed cookie token and binds it to this quotation.
        const attribution = request.cookies.get('shop_attribution')?.value;
        if (attribution) fields.attributionToken = attribution;
      } else confirmedQuoteId = fields.quoteId;
      init.body = JSON.stringify(fields);
      if (!init.headers) init.headers = { 'Content-Type': 'application/json' };
    } catch {
      return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR' } }, { status: 400 });
    }
  }
  if (phase4) {
    const headers = new Headers(init.headers);
    if (request.method !== 'GET') headers.set('Origin', storefrontOrigin());
    const forwarded = cartRoute || quoteRoute || paymentRoute || guestDelivery || path.endsWith('/guest')
      ? [guestCheckout, ...((paymentRoute || guestDelivery || path.endsWith('/guest')) ? [guestOrder] : [])].filter(Boolean).join('; ') : '';
    if (forwarded) headers.set('Cookie', forwarded);
    const key = request.headers.get('idempotency-key');
    if (path === '/checkout/confirm' && key) headers.set('Idempotency-Key', key);
    const revision = request.headers.get('if-match');
    if (addressRoute && revision) headers.set('If-Match', revision);
    init.headers = headers;
  }
  if ((path.endsWith('/sessions') || path.endsWith('/recovery-exchanges')) && path.startsWith('/checkout/guest/')) {
    try { init.body = JSON.stringify({ ...JSON.parse(payload || '{}'), mode: 'browser' }); }
    catch { return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR' } }, { status: 400 }); }
  }
  let identityIntent: 'login' | 'link' | undefined;
  let binding: string | undefined;
  if (identityStartPath(path)) {
    try {
      const data = JSON.parse(payload || '{}') as { intent?: unknown; browserBinding?: unknown };
      if (Object.hasOwn(data, 'browserBinding')) throw new Error('Client binding is not accepted');
      if (data.intent !== 'login' && data.intent !== 'link') throw new Error('Invalid intent');
      identityIntent = data.intent;
      binding = randomBytes(32).toString('base64url');
      init.body = JSON.stringify({ ...data, browserBinding: binding });
    } catch { return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR' } }, { status: 400 }); }
  }
  if (path === '/auth/identity/exchange') {
    let data: { code?: unknown };
    try { data = JSON.parse(payload || '{}') as { code?: unknown }; }
    catch {
      const denied = NextResponse.json({ success: false, error: { code: 'INVALID_IDENTITY_HANDOFF' } }, { status: 400 });
      denied.cookies.set(IDENTITY_BINDING_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
      return denied;
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) data = {};
    const saved = request.cookies.get(IDENTITY_BINDING_COOKIE)?.value;
    if (Object.hasOwn(data, 'browserBinding')) data = {};
    if (!saved || typeof data.code !== 'string' || !data.code) {
      const denied = NextResponse.json({ success: false, error: { code: 'INVALID_IDENTITY_HANDOFF' } }, { status: 400 });
      denied.cookies.set(IDENTITY_BINDING_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
      return denied;
    }
    init.body = JSON.stringify({ code: data.code, browserBinding: saved });
  }
  if (path.startsWith('/plugin-pages/')) {
    init.headers = { 'Content-Type': 'application/json', Origin: storefrontOrigin() };
    if (path.endsWith('/session') && payload) {
      try {
        const body = JSON.parse(payload);
        if (body.surface !== 'shop') return NextResponse.json({ success: false, error: { code: 'FORBIDDEN' } }, { status: 403 });
      } catch { return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR' } }, { status: 400 }); }
    }
  }
  if (path === '/auth/login' && payload) {
    try { init.body = JSON.stringify({ ...JSON.parse(payload), surface: 'storefront' }); }
    catch { return NextResponse.json({ success: false, error: { code: 'VALIDATION_ERROR' } }, { status: 400 }); }
  }
  let access = request.cookies.get(ACCESS_COOKIE)?.value;
  const refresh = request.cookies.get(REFRESH_COOKIE)?.value;
  if (path === '/auth/refresh') {
    if (!refresh) return NextResponse.json({ success: false, error: { code: 'UNAUTHORIZED' } }, { status: 401 });
    init.body = JSON.stringify({ refresh_token: refresh });
    init.headers = { 'Content-Type': 'application/json' };
  }
  const send = (token?: string) => shopApi(upstreamPath, identityIntent === 'login' || passkeyLogin || guestOnly ? undefined : token, init);
  if (path === '/auth/logout') {
    const upstream = await send(access);
    const unavailable = await classifyAvailability(upstream);
    if (unavailable) return unavailableResponse(unavailable);
    if (!upstream.ok) return new NextResponse((await safeCoreFailure(upstream)).body, { status: upstream.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
    const response = NextResponse.json({ success: true, data: { loggedOut: true } });
    clearTokens(response);
    return response;
  }
  const authenticated = !guestOnly && ((passkey && !passkeyLogin) || path.startsWith('/account') || path === '/auth/change-password' ||
    path === '/auth/identity/connections' || identityConnectionPath(path) || identityIntent === 'link' || path === '/auth/identity/exchange' && Boolean(access || refresh) ||
    ((cartRoute && path !== '/cart/merge') || quoteRoute || paymentRoute ? Boolean(access || refresh) || !guestCheckout && !(paymentRoute && guestOrder) : false) ||
    path === '/cart/merge' || path.startsWith('/orders') || path.startsWith('/plugin-pages/') && Boolean(access || refresh));
  let renewed: Tokens | undefined;
  if (authenticated && !access && !refresh) return NextResponse.json({ success: false, error: { code: 'UNAUTHORIZED' } }, { status: 401 });
  let upstream = access || !authenticated ? await send(access) : new Response(null, { status: 401 });
  if (authenticated && upstream.status === 401 && refresh) {
    const refreshResponse = await shopApi('/auth/refresh', undefined, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: refresh }),
    });
    const unavailable = await classifyAvailability(refreshResponse);
    if (unavailable) return unavailableResponse(unavailable);
    if (refreshResponse.ok) {
      const body = await refreshResponse.json() as { data: Tokens };
      renewed = body.data;
      access = renewed.access_token;
      upstream = await send(access);
    } else {
      const rejected = await coreAuthRejection(refreshResponse);
      const failure = refreshResponse.status >= 500 ? await safeCoreFailure(refreshResponse) : refreshResponse;
      const response = NextResponse.json(await failure.json(), { status: failure.status, headers: { 'Cache-Control': 'no-store' } });
      if (rejected) clearTokens(response);
      return response;
    }
  }
  const unavailable = await classifyAvailability(upstream);
  if (unavailable) return unavailableResponse(unavailable);
  if (upstream.status >= 500) {
    const failure = await safeCoreFailure(upstream);
    return NextResponse.json(await failure.json(), { status: failure.status, headers: { 'Cache-Control': 'no-store' } });
  }
  const refreshRejected = path === '/auth/refresh' && await coreAuthRejection(upstream);
  const body = await upstream.json();
  if (passkeyVerified && upstream.ok && (body.success !== true || !validTokens(body.data))) {
    return NextResponse.json({ success: false, error: { code: 'INVALID_SESSION' } }, { status: 502 });
  }
  const socialLogin = path === '/auth/identity/exchange' && upstream.ok && body.data?.intent === 'login';
  if (path === '/auth/identity/exchange' && upstream.ok &&
    (body.success !== true || typeof body.data?.returnTo !== 'string' ||
      (socialLogin ? !validTokens(body.data.auth) : body.data?.intent !== 'link' || body.data?.linked !== true))) {
    const failure = NextResponse.json({ success: false, error: { code: 'IDENTITY_UNAVAILABLE' } }, { status: 502 });
    clearTokens(failure);
    return failure;
  }
  const publicBody = path === '/auth/identity/exchange' && upstream.ok && body.data?.intent === 'login'
    ? { success: true, data: { intent: 'login', returnTo: body.data.returnTo, user: body.data.auth?.user } }
    : digitalDelivery ? body : stripTokens(body);
  const response = NextResponse.json(publicBody, { status: upstream.status });
  if (phase4) {
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    const etag = upstream.headers.get('etag');
    if (addressRoute && etag && /^"\d{1,19}"$/.test(etag)) response.headers.set('ETag', etag);
    if (path === '/cart/merge' || path.startsWith('/checkout/guest/')) {
      for (const cookie of upstream.headers.getSetCookie()) {
        if (/^jiffoo_guest_(?:checkout|order_access)=/.test(cookie) && /;\s*HttpOnly(?:;|$)/i.test(cookie)
          && !/;\s*Domain=/i.test(cookie)) response.headers.append('Set-Cookie', cookie);
      }
    }
  }
  if (path.startsWith('/auth/identity')) response.headers.set('Cache-Control', 'no-store');
  if (identityStartPath(path) && upstream.ok && binding) {
    if (identityIntent === 'login') clearTokens(response);
    response.cookies.set(IDENTITY_BINDING_COOKIE, binding, cookieOptions(storefrontOrigin(), IDENTITY_BINDING_SECONDS));
  }
  if (path === '/auth/identity/exchange') {
    response.cookies.set(IDENTITY_BINDING_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
    if (upstream.ok && body.data?.intent === 'login' && body.data.auth) {
      setTokens(response, body.data.auth as Tokens);
      response.cookies.set(PURCHASE_ORIGIN_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
    }
  }
  if (path.startsWith('/plugin-pages')) response.headers.set('Cache-Control', 'no-store');
  if (path.endsWith('/purchase-origins') && upstream.ok && typeof body.data?.id === 'string') {
    response.cookies.set(PURCHASE_ORIGIN_COOKIE, JSON.stringify({ id: body.data.id }), cookieOptions(storefrontOrigin(), 24 * 60 * 60));
  }
  // Bind cleanup to the quote that used the current purchase origin, never another tab's quote.
  const boundOriginCookie = 'shop_quote_purchase_origin';
  if (path === '/checkout/quotes' && upstream.ok && typeof body.data?.quoteId === 'string') {
    const source = quoteOrigin;
    if (source && source === purchaseOriginId(request.cookies.get(PURCHASE_ORIGIN_COOKIE)?.value)) {
      response.cookies.set(boundOriginCookie, `${body.data.quoteId}:${source}`, cookieOptions(storefrontOrigin(), 3600));
    }
  }
  if (path === '/checkout/confirm' && upstream.ok && typeof confirmedQuoteId === 'string') {
    const origin = purchaseOriginId(request.cookies.get(PURCHASE_ORIGIN_COOKIE)?.value);
    if (origin && request.cookies.get(boundOriginCookie)?.value === `${confirmedQuoteId}:${origin}`) {
      response.cookies.set(boundOriginCookie, '', cookieOptions(storefrontOrigin(), 0));
      response.cookies.set(PURCHASE_ORIGIN_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
    }
  }
  if (refreshRejected) clearTokens(response);
  if (upstream.ok && (passkeyVerified || ['/auth/login', '/auth/register'].includes(path))) {
    response.cookies.set(PURCHASE_ORIGIN_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
    response.cookies.set(IDENTITY_BINDING_COOKIE, '', cookieOptions(storefrontOrigin(), 0));
  }
  if (upstream.ok && (passkeyVerified || ['/auth/login', '/auth/register', '/auth/refresh', '/auth/change-password'].includes(path))) {
    const tokens = (body as { data: Tokens | PasswordTokens }).data;
    setTokens(response, { ...tokens, expires_in: 'expires_in' in tokens ? tokens.expires_in : REFRESH_SECONDS });
  } else if (renewed && !socialLogin) setTokens(response, renewed);
  if (path === '/account' && request.method === 'DELETE' && upstream.ok) clearTokens(response);
  return response;
}

async function guardedHandle(request: NextRequest, context: Params): Promise<NextResponse> {
  const pathname = new URL(request.url).pathname;
  const protectedDelivery = digitalDeliveryPath(pathname.slice('/bff'.length));
  let response: NextResponse;
  try {
    response = await handle(request, context);
  } catch (error) {
    if (!protectedDelivery) throw error;
    response = NextResponse.json({ success: false, error: { code: 'DIGITAL_DELIVERY_UNAVAILABLE' } }, { status: 503 });
  }
  if (protectedDelivery) {
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    response.headers.set('X-Content-Type-Options', 'nosniff');
  } else if (pathname.startsWith('/bff/auth/identity') || pathname.startsWith('/bff/auth/passkeys/')) {
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
  }
  return response;
}
export const GET = guardedHandle;
export const POST = guardedHandle;
export const PUT = guardedHandle;
export const PATCH = guardedHandle;
export const DELETE = guardedHandle;
