import { NextRequest } from 'next/server';
import { afterEach, expect, it, vi } from 'vitest';
import fixtures from '../../../packages/shared/contracts/phase4.fixtures.json';
import { addressBookPort } from '../lib/address-book';
import { GUEST_ACCESS_COOKIE, GUEST_SESSION_COOKIE, guestRecoveryFragment } from '../lib/guest-contract';

vi.mock('server-only', () => ({}));
vi.mock('../lib/core-transport', () => ({ shopApi: vi.fn() }));
import { shopApi } from '../lib/core-transport';
import { GET, POST } from '../app/bff/[...path]/route';

const origin = 'https://shop.example.invalid';
const guestCheckoutCredential = 'a'.repeat(43);
const guestOrderCredential = 'b'.repeat(43);
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });
async function post(path: string, body: object, headers: Record<string, string> = {}) {
  vi.stubEnv('STOREFRONT_URL', origin);
  const url = new URL('/bff/' + path, origin);
  return POST(new NextRequest(url, { method: 'POST', headers: { Origin: origin, ...headers },
    body: JSON.stringify(body) }), { params: Promise.resolve({ path: url.pathname.slice('/bff/'.length).split('/') }) });
}

it('forwards the trusted origin and makes a guest credential HttpOnly without exposing a token in the body', async () => {
  const fixture = fixtures.guestSessionBrowser;
  vi.mocked(shopApi).mockResolvedValue(Response.json(fixture.response.body, { status: 201, headers: fixture.response.headers }));
  const response = await post('checkout/guest/sessions', { mode: 'native' });
  expect(response.headers.get('set-cookie')).toContain('HttpOnly; Secure; SameSite=Lax');
  expect((await response.json()).data).not.toHaveProperty('token');
  const [, token, init] = vi.mocked(shopApi).mock.calls[0];
  expect(token).toBeUndefined();
  expect(new Headers(init?.headers).get('origin')).toBe(origin);
  expect(JSON.parse(String(init?.body))).toEqual({ mode: 'browser' });
});

it('rejects cross-origin guests, forwards only guest proof on recovery reads, and denies legacy order writes', async () => {
  expect((await post('checkout/guest/sessions', {}, { Origin: 'https://other.example.invalid' })).status).toBe(403);
  expect((await post('orders', {})).status).toBe(404);
  expect(shopApi).not.toHaveBeenCalled();
  vi.mocked(shopApi).mockResolvedValue(Response.json({ success: true, data: { id: 'order-fixture' } }));
  await GET(new NextRequest(origin + '/bff/orders/order-fixture/guest', { headers: { Cookie: `shop_access=customer; ${GUEST_ACCESS_COOKIE}=${guestOrderCredential}; unrelated=discard` } }),
    { params: Promise.resolve({ path: ['orders', 'order-fixture', 'guest'] }) });
  expect(vi.mocked(shopApi).mock.calls[0][1]).toBeUndefined();
  expect(new Headers(vi.mocked(shopApi).mock.calls[0][2]?.headers).get('cookie')).toBe(`${GUEST_ACCESS_COOKIE}=${guestOrderCredential}`);
  const link = new URL(fixtures.guestRecoveryLink.url);
  expect(guestRecoveryFragment(link.hash)).toEqual({ token: fixtures.guestRecoveryLink.exchange.token, purpose: 'RECOVER', orderId: 'order-fixture' });
});

it.each([
  {
    case: 'keeps the checkout proof when a stale guest order cookie is malformed',
    cookies: `${GUEST_SESSION_COOKIE}=${guestCheckoutCredential}; ${GUEST_ACCESS_COOKIE}=fixture-guest`,
    forwarded: `${GUEST_SESSION_COOKIE}=${guestCheckoutCredential}`,
    status: 200,
  },
  {
    case: 'forwards no proof if both guest cookies are malformed',
    cookies: `${GUEST_SESSION_COOKIE}=short; ${GUEST_ACCESS_COOKIE}=fixture-guest`,
    forwarded: null,
    status: 401,
  },
  {
    case: 'leaves ownership of canonical order proof to Core',
    cookies: `${GUEST_ACCESS_COOKIE}=${guestOrderCredential}`,
    forwarded: `${GUEST_ACCESS_COOKIE}=${guestOrderCredential}`,
    status: 404,
  },
])('$case for guest payment', async ({ cookies, forwarded, status }) => {
  vi.mocked(shopApi).mockResolvedValue(Response.json({ success: status === 200 }, { status }));
  const response = await post('payments/create-session?owner=guest', { orderId: 'order-fixture' },
    { Cookie: `shop_access=customer; ${cookies}` });
  expect(response.status).toBe(status);
  const [path, token, init] = vi.mocked(shopApi).mock.calls[0];
  expect(path).toBe('/payments/create-session');
  expect(token).toBeUndefined();
  expect(new Headers(init?.headers).get('cookie')).toBe(forwarded);
});

it('uses the revision ETag on explicit default selection and recognizes a conflict', async () => {
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json(fixtures.addressBook, { headers: { ETag: '"2"' } }))
    .mockResolvedValueOnce(Response.json({ success: false }, { status: 412 }));
  const port = addressBookPort(send);
  const book = await port.read();
  expect(book.items[0].address.city).toBe('Test City');
  expect(book.defaultAddressId).toBeNull();
  expect(await port.mutate({ kind: 'make-default', entryId: book.items[0].id }, book.revision)).toEqual({ kind: 'conflict' });
  expect(send.mock.calls[1]).toEqual(['/bff/account/addresses/address-fixture/default', {
    method: 'PUT', headers: { 'If-Match': '"2"' }, cache: 'no-store',
  }]);
});
