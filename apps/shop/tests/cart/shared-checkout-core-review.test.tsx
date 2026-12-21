import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CoreCheckoutReview } from '../../app/[locale]/checkout/core-checkout-review';
import { coreCheckout } from '../../lib/self-hosted-checkout';

afterEach(() => vi.unstubAllGlobals());

it('confirms the Core quote in the shared flow and retries payment without a second order', async () => {
  const items = [{ productId: 'product-1', variantId: 'variant-1', quantity: 2 }];
  const quote = {
    currency: 'USD', subtotal: '12.50', shippingOptions: [{ id: 'provider:courier', label: 'Courier', amount: '3.25' }],
    paymentMethods: [{ providerSlug: 'manual-payment', displayName: 'Manual payment' }],
  };
  const success = (data: object) => Response.json({ success: true, data });
  const fetcher = vi.fn()
    .mockResolvedValueOnce(success(quote))
    .mockResolvedValueOnce(success({ ...quote, total: '15.75' }))
    .mockResolvedValueOnce(success({ id: 'order-1', orderNumber: 'TEST-1' }))
    .mockResolvedValueOnce(Response.json({ success: false, error: { code: 'PAYMENT_OUTCOME_UNKNOWN', message: 'Check payment status before retrying.' } }))
    .mockResolvedValueOnce(success({ action: { type: 'instructions', text: 'Pay by bank transfer.' } }));
  vi.stubGlobal('fetch', fetcher);

  render(<CoreCheckoutReview locale="en" items={items}
    shippingAddress={{ firstName: 'Test', lastName: 'Customer', phone: '5550100', addressLine1: '1 Test Ave', city: 'Test City', country: 'US' }}
    purchaseOriginId="01234567-0123-4123-8123-0123456789ab"
    onBack={vi.fn()} text={(_key, fallback) => fallback} />);
  const shipping = await screen.findByRole('radio', { name: /Courier/ });
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Place order' })).toBeDisabled();
  fireEvent.click(shipping);
  await screen.findByText('Total: $15.75');
  fireEvent.click(screen.getByRole('button', { name: 'Place order' }));
  await screen.findByText('Check payment status before retrying.');
  fireEvent.click(screen.getByRole('button', { name: 'Continue payment' }));
  await screen.findByText('Pay by bank transfer.');

  expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
    '/bff/checkout/quote', '/bff/checkout/quote', '/bff/orders',
    '/bff/payments/create-session', '/bff/payments/create-session',
  ]);
  const orderBody = JSON.parse(fetcher.mock.calls[2][1].body);
  expect(orderBody).toMatchObject({
    items, shippingOptionId: 'provider:courier', paymentMethod: 'manual-payment', expectedTotal: '15.75',
    pluginPurchaseOriginId: '01234567-0123-4123-8123-0123456789ab',
  });
  expect(orderBody.idempotencyKey).toEqual(expect.any(String));
  const payments = fetcher.mock.calls.slice(3).map(([, init]) => JSON.parse(init.body));
  expect(payments[0]).toMatchObject({ orderId: 'order-1', idempotencyKey: expect.any(String) });
  await waitFor(() => expect(payments[1]).toEqual(payments[0]));
});

it('does not submit an unconfirmed shipping choice, unavailable tax, or a payment method outside the quote', () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const quote = {
    currency: 'USD', subtotal: '12.50', total: '15.75',
    shippingOptions: [{ id: 'provider:courier', label: 'Courier', amount: '3.25' }],
    paymentMethods: [{ providerSlug: 'manual-payment', displayName: 'Manual payment' }],
  };
  expect(() => coreCheckout.order([], quote, {}, 'manual-payment', 'draft')).toThrow(/shipping option/);
  expect(() => coreCheckout.order([], { ...quote, taxUnavailable: true }, {}, 'manual-payment', 'draft')).toThrow(/complete Core quote/);
  expect(() => coreCheckout.order([], quote, { shippingOptionId: 'provider:courier' }, 'unavailable', 'draft')).toThrow(/offered payment method/);
  expect(fetcher).not.toHaveBeenCalled();
});
