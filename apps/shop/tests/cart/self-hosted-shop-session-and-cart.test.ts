import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountApi, authApi, cartApi } from '../../lib/api';

const cfLogin = vi.hoisted(() => vi.fn(async () => ({ success: true, data: { access_token: 'cf-session' } })));
vi.mock('shared', async (original) => ({
  ...await original<object>(),
  createShopClient: () => ({ login: cfLogin }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  cfLogin.mockClear();
});

describe('Shared Shop session and cart', () => {
  it('uses the Core cookie session for the existing login and account controls', async () => {
    vi.stubEnv('NEXT_PUBLIC_JIFFOO_DEPLOYMENT', 'self-hosted');
    const user = { id: 'customer-1', email: 'shopper@example.test' };
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: true, data: { user } }))
      .mockResolvedValueOnce(Response.json({ success: true, data: user }));
    vi.stubGlobal('fetch', fetcher);

    expect((await authApi.login(user.email, 'fixture-password')).data).toEqual({ user });
    expect((await accountApi.getProfile()).data).toEqual(user);
    expect(fetcher).toHaveBeenCalledWith('/bff/auth/login', expect.objectContaining({
      method: 'POST', credentials: 'same-origin', body: JSON.stringify({ email: user.email, password: 'fixture-password' }),
    }));
    expect(fetcher).toHaveBeenCalledWith('/bff/account/profile', expect.objectContaining({ method: 'GET' }));
    expect(cfLogin).not.toHaveBeenCalled();
  });

  it('keeps Cloudflare login on its existing API client', async () => {
    vi.stubEnv('NEXT_PUBLIC_JIFFOO_DEPLOYMENT', undefined);
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);

    expect((await authApi.login('shopper@example.test', 'fixture-password')).success).toBe(true);
    expect(cfLogin).toHaveBeenCalledWith({ email: 'shopper@example.test', password: 'fixture-password' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('sends the guest-cart merge to Core and maps decimal amounts for the shared cart display', async () => {
    vi.stubEnv('NEXT_PUBLIC_JIFFOO_DEPLOYMENT', 'self-hosted');
    const items = [{ productId: 'product-1', variantId: 'variant-1', quantity: 2 }];
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ success: true, data: {
      items: [{ ...items[0], price: '6.25', subtotal: '12.50' }], subtotal: '12.50', total: '12.50',
    } }));
    vi.stubGlobal('fetch', fetcher);

    const cart = await cartApi.batchAddToCart(items);

    expect(fetcher).toHaveBeenCalledWith('/bff/cart/items/batch', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ items }),
    }));
    expect(cart.data).toMatchObject({ items: [{ price: 6.25, subtotal: 12.5 }], subtotal: 12.5, total: 12.5 });
  });
});
