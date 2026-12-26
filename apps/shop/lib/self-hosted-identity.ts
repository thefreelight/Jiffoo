import { safeNextPath } from './auth-contract';
import type { ShopLocale } from './locale';
import type { IdentityConnection, IdentityProvider } from './social-auth';
import { selfHostedRequest } from './self-hosted-commerce';

export function coreIdentityReturnTo(value: string | null | undefined, locale: ShopLocale): string {
  const safe = safeNextPath(value, locale);
  const pathname = new URL(safe, 'https://store.invalid').pathname;
  return pathname === `/${locale}` || pathname.startsWith(`/${locale}/`) ? safe : `/${locale}`;
}

type IdentityExchange =
  | { intent: 'login'; returnTo: string }
  | { intent: 'link'; returnTo: string; linked: true };

export const coreIdentity = {
  providers: () => selfHostedRequest<{ providers: IdentityProvider[] }>('GET', '/auth/identity/providers'),
  connections: () => selfHostedRequest<{ hasPassword: boolean; identities: IdentityConnection[] }>('GET', '/auth/identity/connections'),
  unlink: (id: string) => selfHostedRequest('DELETE', `/auth/identity/connections/${encodeURIComponent(id)}`),
  start(slug: string, intent: 'login' | 'link', locale: ShopLocale, next: string) {
    return selfHostedRequest<{ authorizationUrl: string }>('POST', `/auth/identity/${encodeURIComponent(slug)}/start`, {
      intent, locale, returnTo: coreIdentityReturnTo(next, locale),
    });
  },
  exchange: (code: string) => selfHostedRequest<IdentityExchange>('POST', '/auth/identity/exchange', { code }),
};
