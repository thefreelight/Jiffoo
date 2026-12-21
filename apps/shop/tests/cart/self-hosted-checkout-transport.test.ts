// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '../../app/bff/[...path]/route';

const shopApi = vi.hoisted(() => vi.fn<(path: string, token: string | undefined, init: RequestInit) => Promise<Response>>());

vi.mock('@/lib/core-transport', () => ({ shopApi }));

const origin = 'https://store.example';
const destination = { country: 'US', state: 'CA', postalCode: '94103' };

function quoteRequest() {
  return new NextRequest(`${origin}/bff/checkout/quote`, {
    method: 'POST',
    headers: { Origin: origin, Cookie: 'shop_access=checkout-session', 'Content-Type': 'application/json' },
    body: JSON.stringify({ shippingAddress: destination }),
  });
}

const params = { params: Promise.resolve({ path: ['checkout', 'quote'] }) };

afterEach(() => {
  vi.unstubAllEnvs();
  shopApi.mockReset();
});

describe('Self-hosted Shop checkout transport', () => {
  it('passes the shopper session to Core and returns its quote unchanged', async () => {
    vi.stubEnv('JIFFOO_DEPLOYMENT', 'self-hosted');
    vi.stubEnv('STOREFRONT_URL', origin);
    const quote = { total: '12.50', shippingOptions: [{ id: 'free-shipping:free', amount: '0.00' }] };
    shopApi.mockResolvedValueOnce(Response.json({ success: true, data: quote }));

    const response = await POST(quoteRequest(), params);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true, data: quote });
    expect(shopApi).toHaveBeenCalledExactlyOnceWith('/checkout/quote', 'checkout-session', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shippingAddress: destination }),
    });
  });

  it('does not expose the Core BFF when Cloudflare runs the Shop', async () => {
    vi.stubEnv('JIFFOO_DEPLOYMENT', undefined);

    expect((await POST(quoteRequest(), params)).status).toBe(404);
    expect(shopApi).not.toHaveBeenCalled();
  });
});
