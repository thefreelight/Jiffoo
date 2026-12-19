import axios, { AxiosError, type AxiosAdapter } from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { promotionClaim } from '@shop-themes/bokmoo/src/lib/api';

vi.mock('shared', async () => ({
  ...(await import('../../../../packages/shared/api/create-client')),
  ...(await import('../../../../packages/shared/src/utils/constants')),
}));

const previous = axios.defaults.adapter;
afterEach(() => {
  axios.defaults.adapter = previous;
  window.localStorage.clear();
  document.cookie = 'auth_token=; Path=/; Max-Age=0';
  delete window.__JIFFOO_THEME_HOST__;
  vi.restoreAllMocks();
  vi.resetModules();
});

async function setup(failure?: 'expired' | 'offline' | 'late' | 'switch') {
  const calls: string[] = [];
  const adapter: AxiosAdapter = async (config) => {
    const url = config.url!;
    calls.push(url);
    const response = {
      config,
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { success: true, data: { state: 'claimed' } },
    };
    if (url.endsWith('/auth/refresh')) {
      if (failure === 'offline')
        throw new AxiosError('offline', 'ERR_NETWORK', config);
      if (failure === 'switch')
        localStorage.setItem('auth_token', 'other-account');
      if (failure !== 'expired')
        return {
          ...response,
          data: {
            success: true,
            data: { access_token: 'new', refresh_token: 'rotated' },
          },
        };
    } else if (config.headers.Authorization === 'Bearer new') return response;
    if (failure === 'late' && url === '/cart/items')
      await new Promise((resolve) => setTimeout(resolve, 20));
    throw new AxiosError(
      'unauthorized',
      'ERR_BAD_REQUEST',
      config,
      {},
      {
        ...response,
        status: 401,
        data: {
          success: false,
          error: { code: 'UNAUTHORIZED', message: 'Sign in' },
        },
      }
    );
  };
  axios.defaults.adapter = adapter;
  const { apiClient, cartApi, ordersApi } = await import('@/lib/api');
  const { shopperPromotion } = await import('@/lib/themes/promotion-session');
  window.__JIFFOO_THEME_HOST__ = { shopperPromotion } as NonNullable<
    Window['__JIFFOO_THEME_HOST__']
  >;
  apiClient.storeSession('old', 'refresh');
  return { calls, cartApi, ordersApi, apiClient };
}

it('shares one refresh across a real claim, cart and order request, then retries each 401 once', async () => {
  const { calls, cartApi, ordersApi } = await setup();
  const [claim, cart, order] = await Promise.all([
    promotionClaim('offer', true),
    cartApi.addToCart('p', 1, 'v'),
    ordersApi.createOrder({
      items: [{ productId: 'p', variantId: 'v', quantity: 1 }],
    }),
  ]);
  expect(claim).toBe('claimed');
  expect(cart.success && order.success).toBe(true);
  expect(calls.filter((c) => c.endsWith('/auth/refresh'))).toHaveLength(1);
  for (const route of ['/promotions/offer/claim', '/cart/items', '/orders'])
    expect(calls.filter((c) => c === route)).toHaveLength(2);
  expect(localStorage.getItem('refresh_token')).toBe('rotated');
});

it('expires a rejected session without repeated claim attempts', async () => {
  const { calls, apiClient } = await setup('expired');
  await expect(promotionClaim('offer', true)).rejects.toMatchObject({
    status: 401,
  });
  expect(apiClient.getToken()).toBeNull();
  expect(calls).toHaveLength(2);
});

it('keeps the account and avoids a login redirect on a refresh network error', async () => {
  const { apiClient } = await setup('offline');
  await expect(promotionClaim('offer', true)).rejects.toMatchObject({
    status: 503,
  });
  expect(apiClient.getToken()).toBe('old');
});

it('retries a late cart response with the account already refreshed by the claim', async () => {
  const { calls, cartApi } = await setup('late');
  const [claim, cart] = await Promise.all([
    promotionClaim('offer', true),
    cartApi.addToCart('p', 1, 'v'),
  ]);
  expect(claim).toBe('claimed');
  expect(cart.success).toBe(true);
  expect(calls.filter((c) => c.endsWith('/auth/refresh'))).toHaveLength(1);
});

it('does not overwrite a new account or replay an old order across accounts', async () => {
  const { apiClient, ordersApi, calls } = await setup('switch');
  const answer = await ordersApi.createOrder({
    items: [{ productId: 'p', variantId: 'v', quantity: 1 }],
  });
  expect(answer.success).toBe(false);
  expect(apiClient.getToken()).toBe('other-account');
  expect(calls.filter((c) => c === '/orders')).toHaveLength(1);
});
