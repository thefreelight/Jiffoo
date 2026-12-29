import { afterEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
vi.mock('server-only', () => ({}));
vi.mock('../lib/core-transport', () => ({ shopApi: vi.fn() }));
import { shopApi } from '../lib/core-transport';
import { POST } from '../app/bff/[...path]/route';
import { ACCESS_COOKIE, PURCHASE_ORIGIN_COOKIE, purchaseOriginId } from '../lib/auth-contract';

const origin = 'http://127.0.0.1:3003';
const source = 'a89b8122-6346-4da0-b302-aec0b60b4185';
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

async function quote(cookieOrigin: string | undefined, checkoutOrigin?: string, cookieAttribution?: string, clientAttribution?: string) {
  vi.stubEnv('STOREFRONT_URL', origin);
  vi.mocked(shopApi).mockResolvedValue(Response.json({ success: true, data: { quoteId: 'quote-id' } }, { status: 201 }));
  const request = new NextRequest(`${origin}/bff/checkout/quotes`, { method: 'POST', headers: {
    Origin: origin, 'Content-Type': 'application/json',
    Cookie: `${ACCESS_COOKIE}=core-token; ${PURCHASE_ORIGIN_COOKIE}=${encodeURIComponent(JSON.stringify({ id: cookieOrigin }))}${cookieAttribution ? `; shop_attribution=${encodeURIComponent(cookieAttribution)}` : ''}`,
  }, body: JSON.stringify({ pluginPurchaseOriginId: checkoutOrigin, attributionToken: clientAttribution }) });
  const response = await POST(request, { params: Promise.resolve({ path: ['checkout', 'quotes'] }) });
  return { response, sent: JSON.parse(String(vi.mocked(shopApi).mock.calls.at(-1)![2]!.body)) };
}

it('binds the purchase origin on the quote and clears only the origin consumed by confirmation', async () => {
  const first = await quote(source, source);
  expect(first.response.status).toBe(201);
  expect(first.sent.pluginPurchaseOriginId).toBe(source);
  const bound = first.response.cookies.get('shop_quote_purchase_origin')!.value;
  const request = new NextRequest(`${origin}/bff/checkout/confirm`, { method: 'POST', headers: { Origin: origin,
    'Idempotency-Key': 'fixture-key', Cookie: `${ACCESS_COOKIE}=core-token; ${PURCHASE_ORIGIN_COOKIE}=${encodeURIComponent(JSON.stringify({ id: source }))}; shop_quote_purchase_origin=${encodeURIComponent(bound)}` },
    body: JSON.stringify({ quoteId: 'quote-id', confirmationDigest: 'digest', attributionToken: 'forged-on-confirm' }) });
  vi.mocked(shopApi).mockResolvedValue(Response.json({ success: true, data: { order: { id: 'existing-order' } } }, { status: 201 }));
  const result = await POST(request, { params: Promise.resolve({ path: ['checkout', 'confirm'] }) });
  expect(result.cookies.get(PURCHASE_ORIGIN_COOKIE)?.value).toBe('');
  expect(new Headers(vi.mocked(shopApi).mock.calls.at(-1)![2]!.headers).get('Idempotency-Key')).toBe('fixture-key');
  expect(JSON.parse(String(vi.mocked(shopApi).mock.calls.at(-1)![2]!.body))).toEqual({ quoteId: 'quote-id', confirmationDigest: 'digest' });
});

it('forwards only the protected cookie attribution independently of the checked-out plugin origin', async () => {
  const result = await quote(source, source, 'signed.cookie.token', 'forged-body-token');
  expect(result.sent).toMatchObject({ pluginPurchaseOriginId: source, attributionToken: 'signed.cookie.token' });
  expect(result.response.cookies.get('shop_quote_purchase_origin')?.value).toBe(`quote-id:${source}`);
  expect((await quote(source, source, undefined, 'body-only-token')).sent).not.toHaveProperty('attributionToken');
  const ordinary = await quote(source, undefined, 'signed.cookie.token', 'forged-body-token');
  expect(ordinary.sent).toEqual({ attributionToken: 'signed.cookie.token' });
  expect(ordinary.response.cookies.get('shop_quote_purchase_origin')).toBeUndefined();
});

it('does not infer an ordinary order source from a different tab cookie', async () => {
  const next = await quote(source);
  expect(next.response.status).toBe(201);
  expect(next.sent).not.toHaveProperty('pluginPurchaseOriginId');
});

it('does not replace an open checkout source or erase a newer tab intent', async () => {
  const newer = 'b89b8122-6346-4da0-b302-aec0b60b4185';
  const first = await quote(newer, source);
  expect(first.sent.pluginPurchaseOriginId).toBe(source);
  expect(first.response.cookies.get('shop_quote_purchase_origin')).toBeUndefined();
});

it('ignores malformed intent cookies when taking a checkout snapshot', () => {
  for (const value of [undefined, '', 'broken', 'null', '{}', '{"id":"//evil.example"}']) expect(purchaseOriginId(value)).toBeUndefined();
  expect(purchaseOriginId(JSON.stringify({ id: source }))).toBe(source);
});
