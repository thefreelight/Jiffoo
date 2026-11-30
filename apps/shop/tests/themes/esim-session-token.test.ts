import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getEsimAffiliatePartner } from '@shop-themes/esim/src/lib/api';

// The token the eSIM mall sends (esim 0.0.32). A sign-in on the brand's site reaches the mall through the
// family cookie; the mall used to copy that token into its own storage on first read, and the copy outlived
// the sign-out it came from and went stale once the brand's site refreshed its token. The mall now follows
// the storefront's own rule: its own token while it holds a refresh token of its own, otherwise the cookie's.

const partner = { data: { id: 'partner-1', userId: 'user-1', code: 'BOKMOO', status: 'active', commissionRate: 0.1 } };

async function authorizationSent(): Promise<string | undefined> {
  const call = vi.mocked(fetch).mock.calls.at(-1);
  return (call?.[1]?.headers as Record<string, string> | undefined)?.Authorization;
}

describe('the eSIM mall’s token', () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.cookie = 'auth_token=; Path=/; Max-Age=0';
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => partner }) as unknown as Response));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.clear();
    document.cookie = 'auth_token=; Path=/; Max-Age=0';
  });

  it('is the one the brand’s site left in the family cookie, and it is not copied into storage', async () => {
    document.cookie = 'auth_token=from.the.cookie; Path=/';
    await getEsimAffiliatePartner({ baseUrl: '/api' });
    expect(await authorizationSent()).toBe('Bearer from.the.cookie');
    expect(window.localStorage.getItem('auth_token'), 'nothing of its own: it follows the cookie').toBeNull();
  });

  it('keeps following the cookie even with an old copy in its storage, as long as it holds no refresh token of its own', async () => {
    window.localStorage.setItem('auth_token', 'old.copy');
    document.cookie = 'auth_token=fresh.from.the.cookie; Path=/';
    await getEsimAffiliatePartner({ baseUrl: '/api' });
    expect(await authorizationSent()).toBe('Bearer fresh.from.the.cookie');
  });

  it('sends its own token once it has signed in itself (a refresh token beside the access token)', async () => {
    window.localStorage.setItem('auth_token', 'its.own');
    window.localStorage.setItem('refresh_token', 'its.refresh');
    document.cookie = 'auth_token=the.sibling.ones; Path=/';
    await getEsimAffiliatePartner({ baseUrl: '/api' });
    expect(await authorizationSent()).toBe('Bearer its.own');
  });

  it('is sent by an explicit token when the caller hands one over', async () => {
    document.cookie = 'auth_token=from.the.cookie; Path=/';
    await getEsimAffiliatePartner({ baseUrl: '/api', token: 'handed.over' });
    expect(await authorizationSent()).toBe('Bearer handed.over');
  });
});
