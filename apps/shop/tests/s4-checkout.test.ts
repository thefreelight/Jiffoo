// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { CheckoutView } from '../components/checkout-view';
import fixtures from '../../../packages/shared/contracts/phase4.fixtures.json';

const state = vi.hoisted(() => ({ send: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: state.refresh }) }));
vi.mock('../lib/client-availability', () => ({ availabilityFetch: state.send, useShopAvailability: () => ({ blocked: false, message: '', clear: vi.fn(), capture: () => false }) }));

const cart = { id: 'cart-fixture', revision: '4', items: [{ id: 'line', productId: 'product-fixture', variantId: 'variant-fixture', productName: 'Fixture product', productImage: '', requiresShipping: false, price: '10.00', subtotal: '10.00', quantity: 1, maxQuantity: 5 }], itemCount: 1, subtotal: '10.00' };
const preview = { currency: 'USD', subtotal: '10.00', total: '10.00', shippingOptions: [], paymentMethods: [{ providerSlug: 'fixture-payment', displayName: 'Fixture payment' }] };
const formal = { ...fixtures.quotation.data, expiresAt: new Date(Date.now() + 600_000).toISOString() };
let root: ReturnType<typeof createRoot> | undefined;
async function render() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(createElement(CheckoutView, { cart, locale: 'en', address: null, countries: [], requiredCountries: [], email: 'buyer@example.test', currency: 'USD' })));
  return container;
}
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined; document.body.replaceChildren(); vi.unstubAllGlobals(); vi.resetAllMocks();
});
function button(container: Element, name: string) {
  return [...container.querySelectorAll('button')].find(element => element.textContent?.trim() === name)!;
}
async function quote(container: Element) {
  const form = container.querySelector('form')!;
  await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await act(async () => container.querySelector<HTMLInputElement>('input[name="payment"]')!.click());
  await act(async () => button(container, 'Review purchase').click());
}

it('reviews the authoritative discounts and total, then confirms by digest and key before creating payment', async () => {
  state.send.mockResolvedValueOnce(Response.json({ data: preview }))
    .mockResolvedValueOnce(Response.json({ success: true, data: formal }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { order: { id: 'existing-order' }, replayed: false } }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { action: { type: 'redirect' } } }));
  const container = await render();
  await quote(container);
  expect(container.textContent).toContain('$22.80');
  expect(container.textContent).toContain('$2.00');
  expect(state.send.mock.calls.map(([path]) => path)).toEqual(['/bff/checkout/quote', '/bff/checkout/quotes']);
  expect(JSON.parse(state.send.mock.calls[1][1].body)).toEqual({ source: { type: 'CART', cartId: 'cart-fixture', revision: '4' }, paymentMethod: 'fixture-payment' });
  await act(async () => button(container, 'Pay $22.80').click());
  const [path, request] = state.send.mock.calls[2];
  expect(path).toBe('/bff/checkout/confirm');
  expect(request.headers['Idempotency-Key']).toEqual(expect.any(String));
  expect(JSON.parse(request.body)).toEqual({ quoteId: formal.quoteId, confirmationDigest: formal.confirmationDigest });
  expect(state.send.mock.calls[3][0]).toBe('/bff/payments/create-session');
  expect(container.querySelector('a[href="/en/account/orders/existing-order"]')).toBeTruthy();
});

it('never creates payment or a legacy order after a changed quotation and waits for new confirmation', async () => {
  state.send.mockResolvedValueOnce(Response.json({ data: preview }))
    .mockResolvedValueOnce(Response.json({ success: true, data: formal }, { status: 201 }))
    .mockResolvedValueOnce(Response.json(fixtures.quotationChanged, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { ...cart, revision: '5' } }));
  const container = await render();
  await quote(container);
  await act(async () => button(container, 'Pay $22.80').click());
  await act(async () => button(container, 'Refresh quote').click());
  expect(state.send.mock.calls.map(([path]) => path)).toEqual(['/bff/checkout/quote', '/bff/checkout/quotes', '/bff/checkout/confirm', '/bff/cart']);
  expect(button(container, 'Review purchase').disabled).toBe(true);
});

it('keeps the existing order after a payment conflict without rotating the request key', async () => {
  state.send.mockResolvedValueOnce(Response.json({ data: preview }))
    .mockResolvedValueOnce(Response.json({ success: true, data: formal }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ success: true, data: { order: { id: 'existing-order' }, replayed: false } }, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ success: false, error: { code: 'PAYMENT_IDEMPOTENCY_CONFLICT', details: { creationExpired: true } } }, { status: 409 }));
  const container = await render();
  await quote(container);
  await act(async () => button(container, 'Pay $22.80').click());
  expect(state.send.mock.calls.map(([path]) => path)).toEqual(['/bff/checkout/quote', '/bff/checkout/quotes', '/bff/checkout/confirm', '/bff/payments/create-session']);
  expect(JSON.parse(state.send.mock.calls[3][1].body).idempotencyKey).toEqual(expect.any(String));
  expect(container.querySelector('a[href="/en/account/orders/existing-order"]')).toBeTruthy();
});
