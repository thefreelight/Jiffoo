import React from 'react';
import { render, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { it, expect, vi, afterEach } from 'vitest';
import Checkout from '../../app/[locale]/checkout/page';
import { common } from 'shared/src/i18n/messages/zh-Hans/common';

const api = vi.hoisted(() => ({
  order: vi.fn(),
  push: vi.fn(),
  post: vi.fn(),
  toast: vi.fn(),
  intent: vi.fn(),
  session: vi.fn(),
}));
vi.mock('@/lib/api', () => ({
  ordersApi: { createOrder: api.order },
  apiClient: { post: api.post },
  paymentApi: {
    createIntent: api.intent,
    createSession: api.session,
    getAvailableMethods: async () => ({
      success: true,
      data: [{ name: 'stripe' }],
    }),
  },
}));
vi.mock('@/components/ui/toaster', () => ({ toast: api.toast }));
vi.mock('@/components/stripe-checkout-modal', () => ({
  StripeCheckoutModal: () => null,
}));
vi.mock('@/components/ui/state-components', () => ({}));
vi.mock('@/hooks/use-localized-navigation', () => ({
  useLocalizedNavigation: () => ({
    locale: 'zh-Hans',
    getHref: (path: string) => path,
    push: api.push,
  }),
}));
vi.mock('@/store/store', () => ({ useStoreContext: () => ({}) }));
vi.mock('@/store/auth', () => ({
  useAuthStore: () => ({}),
  associateAffiliateVisitor: async () => {},
}));
vi.mock('@/store/cart', () => {
  const state = () => ({
    cart: { items: [{ id: '1', quantity: 1, subtotal: 40 }] },
  });
  return { useCartStore: Object.assign(state, { getState: state }) };
});
vi.mock('shared/src/i18n/react', () => ({
  useT: () => (key: string) =>
    Reflect.get(common.errors, key.split('.').pop()!) || key,
}));
vi.mock('@/lib/themes/provider', () => ({
  useShopTheme: () => ({
    theme: {
      components: {
        CheckoutPage: ({ onSubmit, availablePaymentMethods }: any) => (
          <button
            onClick={() =>
              onSubmit({
                paymentMethod: availablePaymentMethods[0]?.name,
                email: '',
                firstName: '',
                lastName: '',
                city: '',
                phone: '',
                addressLine1: '',
                state: '',
                postalCode: '',
                country: '',
              })
            }
          >
            {availablePaymentMethods.length ? 'ready' : 'loading'}
          </button>
        ),
      },
    },
  }),
}));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});
it('blocks submission before payment options arrive', async () => {
  const view = render(<Checkout />);
  fireEvent.click(view.getByText('loading'));
  await view.findByText('ready');
  expect(api.order).not.toHaveBeenCalled();
  expect(api.toast.mock.calls[0][0].title).toBe('暂时无法付款');
});
it('reads nested native order failures and locks concurrent submits', async () => {
  api.order.mockResolvedValue({
    success: false,
    error: { code: 'INSUFFICIENT_STOCK', message: 'No stock' },
  });
  const button = await render(<Checkout />).findByText('ready');
  fireEvent.click(button);
  fireEvent.click(button);
  await waitFor(() =>
    expect(api.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: '下单失败',
        description: expect.stringContaining('库存不足'),
      })
    )
  );
  expect(api.order).toHaveBeenCalledTimes(1);
});
it('tries hosted checkout without a public key and distinguishes existing orders', async () => {
  vi.stubEnv('NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY', '');
  api.order.mockResolvedValue({ success: true, data: { id: 'test' } });
  api.post.mockResolvedValue({ success: false });
  api.session.mockResolvedValue({ success: false });
  fireEvent.click(await render(<Checkout />).findByText('ready'));
  await waitFor(() =>
    expect(api.toast.mock.calls[0][0].title).toContain('订单已创建')
  );
  expect(api.post).toHaveBeenCalledWith(
    '/payments/sessions',
    expect.objectContaining({ orderId: 'test' })
  );
  expect(api.intent).not.toHaveBeenCalled();
});
it('preserves the checkout destination on an expired session', async () => {
  api.order.mockResolvedValue({
    success: false,
    error: { code: 'UNAUTHORIZED' },
  });
  fireEvent.click(await render(<Checkout />).findByText('ready'));
  await waitFor(() => expect(api.push).toHaveBeenCalledWith('/auth/login'));
  expect(sessionStorage.getItem('redirectAfterLogin')).toBe('/checkout');
  sessionStorage.removeItem('redirectAfterLogin');
  expect(api.post).not.toHaveBeenCalled();
});
