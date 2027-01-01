import type { ShopLocale } from './locale';
import { identityStartPath, identityConnectionPath } from './social-auth';

export const ACCESS_COOKIE = 'shop_access';
export const REFRESH_COOKIE = 'shop_refresh';
export const REFRESH_SECONDS = 7 * 24 * 60 * 60;
export const ORIGIN_ERROR = 'INVALID_ORIGIN';
export const PURCHASE_ORIGIN_COOKIE = 'shop_plugin_purchase_origin';

export function purchaseOriginId(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const intent = JSON.parse(value) as { id?: unknown };
    return typeof intent.id === 'string' && /^[0-9a-f-]{36}$/.test(intent.id) ? intent.id : undefined;
  } catch { return undefined; }
}

export function cookieOptions(storefrontUrl: string, maxAge: number) {
  return {
    httpOnly: true as const,
    sameSite: 'lax' as const,
    path: '/' as const,
    secure: new URL(storefrontUrl).protocol === 'https:',
    maxAge,
  };
}

export function stripTokens(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripTokens);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) =>
      !['access_token', 'refresh_token', 'token'].includes(key))
      .map(([key, entry]) => [key, stripTokens(entry)]));
  }
  return value;
}

export function safeNextPath(value: string | string[] | null | undefined, locale: ShopLocale): string {
  const fallback = `/${locale}`;
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  let decoded = value;
  try {
    for (let i = 0; i < 5 && decoded.includes('%'); i += 1) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
  } catch { return fallback; }
  if (!decoded.startsWith('/') || decoded.startsWith('//') ||
    decoded.includes('\\') || /[\x00-\x1f\x7f]/.test(decoded) ||
    /(?:^|\/)(?:https?|javascript|data):/i.test(decoded) ||
    /%(?:2f|5c|3a|00)/i.test(decoded)) return fallback;
  return value;
}

export function recoveryNavigation(
  locale: ShopLocale, next: string | string[] | null | undefined,
) {
  const safe = safeNextPath(next, locale);
  const suffix = safe === `/${locale}` ? '' : `?next=${encodeURIComponent(safe)}`;
  return {
    login: `/${locale}/login${suffix}`,
    forgotPassword: `/${locale}/forgot-password${suffix}`,
  };
}

export function digitalDeliveryPath(path: string): boolean {
  return /^\/orders\/[A-Za-z0-9_-]{1,128}\/fulfillment-units\/[A-Za-z0-9_-]{1,128}\/digital-delivery\/(prepare|release)$/.test(path);
}

export function allowedBffRoute(method: string, path: string): boolean {
  if (/(?:%|\\|\/\/|\.\.)/i.test(path)) return false;
  if (identityStartPath(path)) return method === 'POST';
  if (digitalDeliveryPath(path)) return method === 'POST';
  if (identityConnectionPath(path)) return method === 'DELETE';
  if (path === '/auth/identity/providers' || path === '/auth/identity/connections') return method === 'GET';
  if (path === '/auth/identity/exchange') return method === 'POST';
  if (path === '/plugin-pages') return method === 'GET';
  if (/^\/plugin-pages\/[a-z][a-z0-9-]*\/(?:session|purchase-origins)$/.test(path)) return method === 'POST';
  if (/^\/plugin-pages\/[a-z][a-z0-9-]*\/sessions\/[0-9a-f-]{36}\/(?:refresh|cart|download|product-target)$/.test(path)) return method === 'POST';
  if (/^\/plugin-pages\/[a-z][a-z0-9-]*\/sessions\/[0-9a-f-]{36}$/.test(path)) return method === 'DELETE';
  if (/^\/cart\/items\/c[a-z0-9]{24}$/.test(path)) return ['PUT', 'DELETE'].includes(method);
  if (/^\/orders\/c[a-z0-9]{24}$/.test(path)) return method === 'GET';
  if (/^\/orders\/[A-Za-z0-9_-]{1,128}\/(guest|claim)$/.test(path)) return method === (path.endsWith('/guest') ? 'GET' : 'POST');
  if (/^\/checkout\/quotes\/[a-f0-9-]{36}$/i.test(path)) return method === 'GET';
  if (/^\/account\/addresses\/[a-zA-Z0-9_-]{1,128}(?:\/default)?$/.test(path)) return path.endsWith('/default') ? method === 'PUT' : ['PATCH', 'DELETE'].includes(method);
  if (/^\/orders\/c[a-z0-9]{24}\/cancel$/.test(path)) return method === 'POST';
  if (/^\/orders\/c[a-z0-9]{24}\/tracking-claim$/.test(path)) return method === 'POST';
  if (/^\/payments\/verify\/c[a-z0-9]{24}$/.test(path)) return method === 'GET';
  return new Set([
    'POST /auth/login', 'POST /auth/register', 'POST /auth/refresh',
    'POST /auth/passkeys/login/options', 'POST /auth/passkeys/login/verify',
    'POST /auth/passkeys/register/options', 'POST /auth/passkeys/register/verify',
    'POST /auth/passkeys/list', 'POST /auth/passkeys/remove',
    'POST /auth/logout', 'POST /auth/forgot-password', 'POST /auth/reset-password',
    'POST /auth/resend-verification', 'POST /auth/verify-email/code',
    'GET /auth/verify-email', 'GET /account/profile',
    'PUT /account/profile', 'PUT /account/email',
    'POST /auth/change-password', 'DELETE /account',
    'GET /cart', 'POST /cart/items', 'DELETE /cart',
    'POST /checkout/quote', 'POST /checkout/quotes', 'POST /checkout/confirm', 'GET /orders',
    'POST /checkout/guest/sessions', 'POST /checkout/guest/recovery-requests', 'POST /checkout/guest/recovery-exchanges',
    'POST /cart/merge', 'GET /account/addresses', 'POST /account/addresses',
    'GET /payments/available-methods', 'POST /payments/create-session', 'POST /payments/resume',
  ]).has(`${method} ${path}`);
}
