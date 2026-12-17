import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryStorageAdapter } from '../../../../packages/shared/api/storage-adapters';

// The session of a visitor who orders without an account. The storefront keeps "signed in" apart
// from it: an account's token is the account's, a guest's is used only while there is no account,
// and the sign-in pages never see it. Before this the storefront never asked for a guest session,
// so a visitor's order went out with no session at all and could only fail.

const axiosState = vi.hoisted(() => {
  const state = {
    requestUse: null as null | ((config: any) => any),
    responseOnError: null as null | ((error: any) => Promise<any>),
    guest: vi.fn(),
    sent: [] as Array<{ config: any }>,
  };
  const instance: any = Object.assign(
    vi.fn((config: any) => {
      state.sent.push({ config });
      return Promise.resolve({ data: { success: true, data: { ok: true } }, config });
    }),
    {
      interceptors: {
        request: {
          use: vi.fn((onFulfilled: (config: any) => any) => {
            state.requestUse = onFulfilled;
          }),
        },
        response: {
          use: vi.fn((_onFulfilled: unknown, onError: (error: any) => Promise<any>) => {
            state.responseOnError = onError;
          }),
        },
      },
      defaults: { baseURL: 'https://api.test/api/v1', headers: {} },
    },
  );
  return { state, instance };
});

vi.mock('axios', () => ({
  default: {
    create: vi.fn(() => axiosState.instance),
    post: (...args: unknown[]) => axiosState.state.guest(...args),
    isAxiosError: vi.fn(() => true),
  },
}));

import { AuthClient } from '../../../../packages/shared/api/auth-client';

const GUEST_OK = {
  data: { success: true, data: { access_token: 'guest.jwt.one', refresh_token: 'guest.refresh.one', accountType: 'guest' } },
};

function shopper() {
  return new AuthClient({ baseURL: 'https://api.test/api/v1' }, new MemoryStorageAdapter());
}

// The authorization header the client would put on a request to `url`, read the way the
// interceptor writes it.
const authorizationFor = (client: AuthClient, url: string) => {
  const config = { url, headers: {} as Record<string, string> };
  axiosState.state.requestUse?.(config);
  return config.headers.Authorization ?? null;
};

describe('a visitor who orders without an account', () => {
  beforeEach(() => {
    axiosState.state.guest.mockReset().mockResolvedValue(GUEST_OK);
    axiosState.state.sent.length = 0;
  });

  it('is given a guest session the first time one is needed, and asked for it only once', async () => {
    const client = shopper();
    expect(client.isGuestSession()).toBe(false);

    await expect(client.ensureGuestSession()).resolves.toBe(true);
    await expect(client.ensureGuestSession()).resolves.toBe(true);

    expect(axiosState.state.guest).toHaveBeenCalledTimes(1);
    expect(axiosState.state.guest.mock.calls[0]?.[0]).toBe('https://api.test/api/v1/auth/guest');
    expect(axiosState.state.guest.mock.calls[0]?.[1]).toEqual({ installId: expect.any(String) });
    expect(client.isGuestSession()).toBe(true);
  });

  it('is not taken for someone signed in: no account token is written, and the store still sees nobody signed in', async () => {
    const client = shopper();
    await client.ensureGuestSession();

    expect(client.getToken()).toBeNull();
    expect(client.getRefreshToken()).toBeNull();
    expect(client.isAuthenticated()).toBe(false);
  });

  it('sends the guest token with an order, and an account token instead when there is one', async () => {
    const client = shopper();
    expect(authorizationFor(client, '/orders')).toBeNull();
    await client.ensureGuestSession();
    expect(authorizationFor(client, '/orders')).toBe('Bearer guest.jwt.one');

    client.storeSession('account.jwt.one', 'account.refresh.one');
    expect(authorizationFor(client, '/orders')).toBe('Bearer account.jwt.one');
    expect(client.isGuestSession()).toBe(false);
    // and back to the guest session once the account is gone
    client.clearAuth();
    expect(authorizationFor(client, '/orders')).toBe('Bearer guest.jwt.one');
  });

  it('never sends the guest token to the sign-in pages', async () => {
    const client = shopper();
    await client.ensureGuestSession();

    for (const url of ['/auth/login', '/auth/register', '/auth/me', '/auth/guest', 'https://api.test/api/v1/auth/refresh?x=1']) {
      expect(authorizationFor(client, url), url).toBeNull();
    }
  });

  it('asks together only once', async () => {
    const client = shopper();
    await expect(Promise.all([client.ensureGuestSession(), client.ensureGuestSession(), client.ensureGuestSession()])).resolves.toEqual([true, true, true]);

    expect(axiosState.state.guest).toHaveBeenCalledTimes(1);
  });

  it('is the same guest on the next visit: the name asked under is kept', async () => {
    const storage = new MemoryStorageAdapter();
    const first = new AuthClient({ baseURL: 'https://api.test/api/v1' }, storage);
    await first.ensureGuestSession();
    const next = new AuthClient({ baseURL: 'https://api.test/api/v1' }, storage);

    await next.ensureGuestSession();

    expect(axiosState.state.guest).toHaveBeenCalledTimes(1);
    expect(storage.getItem('guest_install_id')).toEqual(axiosState.state.guest.mock.calls[0]?.[1].installId);
  });

  it('is told the order cannot go on when the store offers no guest session; nothing is kept', async () => {
    axiosState.state.guest.mockRejectedValueOnce(new Error('Request failed with status code 404'));
    const client = shopper();

    await expect(client.ensureGuestSession()).resolves.toBe(false);

    expect(client.isGuestSession()).toBe(false);
    expect(authorizationFor(client, '/orders')).toBeNull();
    // and a later call asks again
    await expect(client.ensureGuestSession()).resolves.toBe(true);
  });

  it('keeps nothing when the store answers without a token', async () => {
    axiosState.state.guest.mockResolvedValueOnce({ data: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many' } } });
    const client = shopper();

    await expect(client.ensureGuestSession()).resolves.toBe(false);
    expect(client.isGuestSession()).toBe(false);
  });

  it('gets the guest session opened again when the old one ran out, and the request is sent once more', async () => {
    const client = shopper();
    await client.ensureGuestSession();
    axiosState.state.guest.mockClear();
    axiosState.state.sent.length = 0;

    const expired = {
      config: { url: '/orders', method: 'post', headers: {} },
      response: { status: 401, data: { success: false, error: { code: 'UNAUTHORIZED', message: 'Login required' } } },
    };
    const retried = await axiosState.state.responseOnError?.(expired);

    expect(axiosState.state.guest).toHaveBeenCalledTimes(1);
    expect(axiosState.state.sent).toHaveLength(1);
    expect(retried).toMatchObject({ data: { success: true } });
    expect(authorizationFor(client, '/orders')).toBe('Bearer guest.jwt.one');
  });

  it('is not sent round in a circle: a request that is refused again is given up', async () => {
    const client = shopper();
    await client.ensureGuestSession();

    const refused = {
      config: { url: '/orders', method: 'post', headers: {}, _retry: true },
      response: { status: 401, data: { success: false, error: { code: 'UNAUTHORIZED', message: 'Login required' } } },
    };
    await expect(axiosState.state.responseOnError?.(refused)).rejects.toBe(refused);
  });

  it('an account whose session ran out is not turned into a guest', async () => {
    const client = shopper();
    client.storeSession('account.jwt.expired', 'account.refresh.one');
    const expired = {
      config: { url: '/orders', method: 'post', headers: {} },
      response: { status: 401, data: { success: false, error: { code: 'UNAUTHORIZED', message: 'x' } } },
    };
    axiosState.state.guest.mockResolvedValueOnce({ data: { success: false } });

    await expect(axiosState.state.responseOnError?.(expired)).rejects.toBe(expired);

    expect(client.isGuestSession()).toBe(false);
    expect(authorizationFor(client, '/orders')).not.toBe('Bearer guest.jwt.one');
  });
});
