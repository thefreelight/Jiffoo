import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/pwa/offline-manager', () => ({
  getOfflineManager: () => ({ isOnline: () => true }),
}));

// The test runner maps the `shared` package to its sources, which do not carry the client factory the built
// package does; the real factory is handed to the storefront's real API module, so what is under test is the
// storefront's own code with the real client behind it.
vi.mock('shared', async () => {
  const clients = await import('../../../../packages/shared/api/create-client');
  const constants = await import('../../../../packages/shared/src/utils/constants');
  return { createShopClient: clients.createShopClient, getShopClient: clients.getShopClient, API_ENDPOINTS: constants.API_ENDPOINTS };
});

// The storefront's own readers and writers of the session (2026-11-30). A sign-in on one host of a site family
// (bokmoo.com) reaches its siblings (esim.bokmoo.com) through the family cookie, but the storefront read its
// token straight from localStorage in four places — the cart's "signed in?" among them, so a visitor signed in
// on the brand's site was a guest with a local cart on the mall — and a sign-in finished outside `login` (the
// social callbacks) was written to localStorage alone, never reaching the cookie. Everything goes through the
// client now, which applies one rule for which token a page sends (see parent-domain-session.test.ts) and
// mirrors what it keeps into the cookie.

const clear = () => {
  window.localStorage.clear();
  document.cookie = 'auth_token=; Path=/; Max-Age=0';
};

describe('the storefront reads the session as the client does', () => {
  beforeEach(clear);
  afterEach(clear);

  it('the cart counts a visitor as signed in on the family cookie alone', async () => {
    document.cookie = 'auth_token=from.bokmoo.com; Path=/';
    const { useCartStore } = await import('@/store/cart');
    expect(useCartStore.getState().isLoggedIn()).toBe(true);
    expect(window.localStorage.getItem('auth_token'), 'and still copies nothing').toBeNull();
  });

  it('and as a guest once nothing is left', async () => {
    const { useCartStore } = await import('@/store/cart');
    expect(useCartStore.getState().isLoggedIn()).toBe(false);
  });
});

describe('the storefront keeps a session it was handed outside login where login keeps one', () => {
  let writes: string[];

  beforeEach(() => {
    clear();
    writes = [];
    // the mall: a subdomain, where the family cookie exists
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, hostname: 'esim.bokmoo.com' } as never);
    vi.spyOn(document, 'cookie', 'set').mockImplementation((value: string) => { writes.push(value); });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clear();
  });

  it('stores the tokens in this host and mirrors the access token into the family cookie', async () => {
    const { authApi } = await import('@/lib/api');
    authApi.storeSession('access.after.google', 'refresh.after.google');
    expect(window.localStorage.getItem('auth_token')).toBe('access.after.google');
    expect(window.localStorage.getItem('refresh_token')).toBe('refresh.after.google');
    expect(writes.some((write) => write.startsWith('auth_token=access.after.google') && write.includes('Domain=bokmoo.com'))).toBe(true);
    expect(writes.some((write) => write.includes('refresh_token')), 'the refresh token stays in this host').toBe(false);
  });

  it('keeps an access token handed over alone', async () => {
    const { authApi } = await import('@/lib/api');
    authApi.storeSession('access.only');
    expect(window.localStorage.getItem('auth_token')).toBe('access.only');
    expect(window.localStorage.getItem('refresh_token')).toBeNull();
  });
});
