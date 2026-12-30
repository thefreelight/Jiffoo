import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from '../app/bff/[...path]/route';
import { allowedBffRoute } from '../lib/auth-contract';

vi.mock('server-only', () => ({}));
const transport = vi.hoisted(() => vi.fn());
vi.mock('../lib/core-transport', () => ({ shopApi: transport }));

const origin = 'https://shop.example';
const path = '/orders/order-a/fulfillment-units/unit-a/digital-delivery/release';
const guest = 'a'.repeat(43);
const secret = 'fixture-private-result';
const post = (query = '', cookie = '', requestOrigin = origin) => {
  vi.stubEnv('STOREFRONT_URL', origin);
  return POST(new NextRequest(origin + '/bff' + path + query, {
    method: 'POST', headers: { origin: requestOrigin, cookie, authorization: 'Bearer ignored-client-header', 'content-type': 'application/json' },
    body: JSON.stringify({ payload: { challenge: 'fixture-challenge' } }),
  }), { params: Promise.resolve({ path: path.slice(1).split('/') }) });
};

afterEach(() => { transport.mockReset(); vi.unstubAllEnvs(); });

it('uses only existing guest cookies on the explicitly selected guest path and preserves opaque delivery data', async () => {
  transport.mockResolvedValue(Response.json({ success: true, data: { token: secret } }, { headers: { etag: 'do-not-forward', 'set-cookie': 'forbidden=1' } }));
  const response = await post('?owner=guest', `jiffoo_guest_order_access=${guest}; shop_access=account; unrelated=never-forward`);
  const [upstream, token, init] = transport.mock.calls[0];
  expect(upstream).toBe(path);
  expect(token).toBeUndefined();
  expect(init.headers.get('authorization')).toBeNull();
  expect(init.headers.get('cookie')).toBe(`jiffoo_guest_order_access=${guest}`);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  expect(response.headers.get('etag')).toBeNull();
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(await response.json()).toEqual({ success: true, data: { token: secret } });
});

it('uses the verified account access cookie on the account path without forwarding guest cookies', async () => {
  transport.mockResolvedValue(Response.json({ success: true, data: {} }));
  expect((await post('', `shop_access=account; jiffoo_guest_order_access=${guest}`)).status).toBe(200);
  const [upstream, token, init] = transport.mock.calls[0];
  expect(upstream).toBe(path);
  expect(token).toBe('account');
  expect(init.headers.get('cookie')).toBeNull();
});

it('denies cross-origin requests and unsupported selectors and sanitizes transport failures', async () => {
  expect(allowedBffRoute('GET', path)).toBe(false);
  expect(allowedBffRoute('POST', path.replace('/release', '/custom'))).toBe(false);
  expect((await post('', '', 'https://other.example')).status).toBe(403);
  expect((await post('?installationId=other')).status).toBe(400);
  expect(transport).not.toHaveBeenCalled();
  transport.mockRejectedValue(new Error(secret));
  const response = await post('?owner=guest', `jiffoo_guest_order_access=${guest}`);
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.text()).not.toContain(secret);
});
