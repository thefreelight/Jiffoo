import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The storefront's own checkout page, from "pay" to the moment the shopper leaves for the
// gateway. What it must get right: a visitor without an account orders under a guest session where
// the store allows that; where it does not, the visitor is sent to sign in instead of being told
// that something went wrong; the easy-pay way is opened on the easy-pay route; and a store that
// takes no payment says so before an order exists that can never be paid.

const h = await vi.hoisted(async () => {
  const React = await import('react');
  const cart = {
    items: [{ id: 'line-1', productId: 'api-credit', variantId: 'api-credit-10', productName: 'API credit card', quantity: 1, price: 68, subtotal: 68, requiresShipping: false }],
    subtotal: 68,
    tax: 0,
    shipping: 0,
    discount: 0,
    total: 68,
    itemCount: 1,
  };
  return {
    React,
    query: new URLSearchParams('orderId=ord_1'),
    clear: vi.fn(),
    paymentMethod: 'epay',
    cart,
    api: {
      get: vi.fn(),
      post: vi.fn(),
      ensureGuestSession: vi.fn(),
      hasAccountToken: false,
    },
    orders: { createOrder: vi.fn(), getOrders: vi.fn() },
    payment: { verifySession: vi.fn(), getAvailableMethods: vi.fn(), createSession: vi.fn(), createIntent: vi.fn() },
    associate: vi.fn(),
    toast: vi.fn(),
    nav: { push: vi.fn(), locale: 'zh-Hans' },
    storeContext: null as Record<string, unknown> | null,
  };
});

vi.mock('@/lib/themes/provider', () => ({
  // The theme's checkout form, reduced to what sends it: a button that hands the page a filled form.
  useShopTheme: () => ({
    theme: {
      components: {
        OrderSuccessPage: ({ orderNumber }: { orderNumber: string }) => h.React.createElement('p', null, orderNumber),
        CheckoutPage: ({ onSubmit, isProcessing }: { onSubmit: (data: Record<string, string>) => void; isProcessing: boolean }) =>
          h.React.createElement(
            'button',
            { type: 'button', 'data-processing': String(isProcessing), onClick: () => onSubmit({
              email: 'shopper@example.com', firstName: '', lastName: '', phone: '13800000000',
              addressLine1: '', city: '', state: '', postalCode: '', country: '',
              paymentMethod: h.paymentMethod, promoCode: '',
            }) },
            'pay',
          ),
      },
    },
    config: {},
    isLoading: false,
  }),
}));

vi.mock('next/navigation', () => ({ useSearchParams: () => h.query }));
vi.mock('@/store/cart', () => ({
  useCartStore: Object.assign(() => ({ cart: h.cart, clearCart: h.clear, removeItem: h.clear }), { getState: () => ({ cart: h.cart, clearCart: h.clear, removeItem: h.clear }) }),
}));
vi.mock('@/store/auth', () => ({
  useAuthStore: () => ({ user: null }),
  associateAffiliateVisitor: (...args: unknown[]) => h.associate(...args),
}));
vi.mock('@/store/store', () => ({
  useStoreContext: () => h.storeContext,
}));
vi.mock('@/hooks/use-localized-navigation', () => ({
  useLocalizedNavigation: () => ({ ...h.nav, getHref: (path: string) => `/zh-Hans${path}` }),
}));
vi.mock('@/lib/api', () => ({
  apiClient: {
    get: (...args: unknown[]) => h.api.get(...args),
    post: (...args: unknown[]) => h.api.post(...args),
    ensureGuestSession: (...args: unknown[]) => h.api.ensureGuestSession(...args),
    isAuthenticated: () => h.api.hasAccountToken,
  },
  ordersApi: { createOrder: (...args: unknown[]) => h.orders.createOrder(...args), getOrders: (...args: unknown[]) => h.orders.getOrders(...args) },
  paymentApi: {
    verifySession: (...args: unknown[]) => h.payment.verifySession(...args),
    getAvailableMethods: (...args: unknown[]) => h.payment.getAvailableMethods(...args),
    createSession: (...args: unknown[]) => h.payment.createSession(...args),
    createIntent: (...args: unknown[]) => h.payment.createIntent(...args),
  },
}));
vi.mock('shared/src/i18n/react', () => ({
  // The catalog of one language, read the way the real hook reads it: a key it does not hold comes back as the key.
  useT: () => {
    const catalog: Record<string, string> = {
      'common.errors.general': '发生错误，请重试。',
      'common.errors.orderFailed': '下单失败',
      'common.errors.paymentNotSetUp': '店铺尚未开通付款，请稍后再试或联系客服。',
      'common.errors.signinRequired': '请登录后继续',
      'common.errors.paymentUnavailable': '暂时无法付款',
    };
    return (key: string) => catalog[key] ?? key;
  },
}));
vi.mock('@/components/ui/toaster', () => ({ toast: (...args: unknown[]) => h.toast(...args) }));
vi.mock('@/components/stripe-checkout-modal', () => ({ StripeCheckoutModal: () => null }));

const { default: CheckoutPage } = await import('@/app/[locale]/checkout/page');

const ORDER = { success: true, data: { id: 'ord_1', orderNumber: 'AB1' } };
// What the page sends for the order: the form's contact details ride along as the customer's e-mail.
const ORDER_DATA = expect.objectContaining({ customerEmail: 'shopper@example.com', locale: 'zh-Hans' });
const NOT_CONFIGURED = { success: false, error: { code: 'EPAY_NOT_CONFIGURED', message: 'Easy-pay channel is not configured' } };

async function pressPay() {
  await act(async () => {
    screen.getByText('pay').click();
  });
}

describe('the checkout page', () => {
  beforeEach(() => {
    h.query = new URLSearchParams('orderId=ord_1');
    h.payment.verifySession.mockReset();
    h.clear.mockReset();
    h.api.get.mockReset().mockResolvedValue({ success: false });
    h.api.post.mockReset();
    h.api.ensureGuestSession.mockReset().mockResolvedValue(true);
    h.api.hasAccountToken = false;
    h.orders.createOrder.mockReset().mockResolvedValue(ORDER);
    h.orders.getOrders.mockReset().mockResolvedValue({ success: true, data: { items: [] } });
    h.payment.getAvailableMethods.mockReset().mockResolvedValue({ success: false, error: { code: 'ROUTE_NOT_FOUND', message: 'no' } });
    h.payment.createSession.mockReset();
    h.payment.createIntent.mockReset();
    h.associate.mockReset().mockResolvedValue(undefined);
    h.toast.mockReset();
    h.nav.push.mockReset();
    h.storeContext = null;
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('where the store lets visitors order without an account', () => {
    beforeEach(() => {
      h.storeContext = { storeId: 's', checkout: { guestCheckout: true } };
    });

    it('asks for the guest session first, then sends the order', async () => {
      h.api.post.mockResolvedValue({ success: true, data: { payUrl: 'https://gateway.test/casher/1' } });
      const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
      render(<CheckoutPage />);
      await pressPay();

      await waitFor(() => expect(h.orders.createOrder).toHaveBeenCalledTimes(1));
      expect(h.api.ensureGuestSession).toHaveBeenCalledTimes(1);
      expect(h.api.ensureGuestSession.mock.invocationCallOrder[0]).toBeLessThan(h.orders.createOrder.mock.invocationCallOrder[0] as number);
      expect(h.orders.createOrder).toHaveBeenCalledWith(ORDER_DATA);
      // … and does not send the shopper to a sign-in page
      expect(h.nav.push).not.toHaveBeenCalledWith('/auth/login');
      quiet.mockRestore();
    });

    it('recovers from one failed guest bootstrap without replaying checkout', async () => {
      h.api.ensureGuestSession.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
      h.api.post.mockResolvedValue({ success: true, data: { payUrl: 'https://qr.alipay.com/example', amount: '68.00' } });
      render(<CheckoutPage />);
      await act(async () => {
        screen.getByText('pay').click();
        screen.getByText('pay').click();
      });
      await screen.findByRole('img', { name: '支付宝付款二维码' });
      expect(h.api.ensureGuestSession).toHaveBeenCalledTimes(2);
      expect(h.orders.createOrder).toHaveBeenCalledTimes(1);
      expect(h.api.post).toHaveBeenCalledTimes(1);
      expect(h.toast).not.toHaveBeenCalled();
    });

    it('does not send an order when the guest session cannot be opened, and says so in words', async () => {
      h.api.ensureGuestSession.mockResolvedValue(false);
      render(<CheckoutPage />);
      await pressPay();

      await waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
      expect(h.orders.createOrder).not.toHaveBeenCalled();
      expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({
        title: '暂时无法开始结账',
        description: expect.stringContaining('尚未下单'),
      }));
    });
  });

  describe('where the store asks for an account', () => {
    it('sends a visitor who is not signed in to the sign-in page, and keeps the way back to the checkout', async () => {
      h.orders.createOrder.mockResolvedValue({ success: false, error: { code: 'UNAUTHORIZED', message: 'Login required' } });
      render(<CheckoutPage />);
      await pressPay();

      await waitFor(() => expect(h.nav.push).toHaveBeenCalledWith('/auth/login'));
      expect(h.api.ensureGuestSession).not.toHaveBeenCalled();
      expect(h.api.post).not.toHaveBeenCalled();
      expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({
        title: '下单失败',
        description: '请登录后继续',
      }));
      expect(sessionStorage.getItem('redirectAfterLogin')).toBe('/zh-Hans/checkout');
    });
  });

  it.each(['pending', 'failed', 'unavailable', 'mismatch', 'missing', 'invalid', 'rejected'])(
    'keeps cart contents when a checkout session is %s', async state => {
      const { default: Success } = await import('@/app/[locale]/order-success/page');
      h.query = new URLSearchParams(state === 'missing' ? '' : state === 'invalid' ? 'session_id=../bad' : 'session_id=cs_123');
      sessionStorage.setItem('checkout_selected_item_ids', JSON.stringify(['line-1']));
      if (state === 'rejected') h.payment.verifySession.mockRejectedValue(new Error('offline'));
      else h.payment.verifySession.mockResolvedValue({
        success: state !== 'unavailable',
        data: { sessionId: state === 'mismatch' ? 'cs_other' : 'cs_123', orderId: 'ord_1',
          status: state === 'failed' || state === 'pending' ? state : 'paid', orderNumber: 'AB1' },
      });
      render(<Success />);
      await waitFor(() => expect(h.nav.push).toHaveBeenCalledWith('/orders'));
      expect(h.clear).not.toHaveBeenCalled();
      expect(sessionStorage.getItem('checkout_selected_item_ids')).toBe('["line-1"]');
      expect(screen.queryByText('AB1')).toBeNull();
    },
  );

  it.each([true, false])('clears only selected lines on paid session return, selected: %s', async selected => {
    const { default: Success } = await import('@/app/[locale]/order-success/page');
    h.query = new URLSearchParams('session_id=cs_123');
    if (selected) sessionStorage.setItem('checkout_selected_item_ids', JSON.stringify(['line-1']));
    h.payment.verifySession.mockResolvedValue({
      success: true, data: { sessionId: 'cs_123', orderId: 'ord_1', status: 'paid', orderNumber: 'AB1' },
    });
    render(<Success />);
    expect(await screen.findByText('AB1')).toBeTruthy();
    expect(h.clear).toHaveBeenCalledTimes(selected ? 1 : 0);
    if (selected) expect(h.clear).toHaveBeenCalledWith('line-1');
  });

  it.each(['PAID', 'PENDING'])('checks the returned order before clearing the cart: %s', async paymentStatus => {
    const { default: Success } = await import('@/app/[locale]/order-success/page');
    h.api.get.mockResolvedValue({ success: true, data: { id: 'ord_1', orderNumber: 'AB1', paymentStatus } });
    render(<Success />);
    if (paymentStatus === 'PAID') {
      expect(await screen.findByText('AB1')).toBeTruthy();
      expect(h.clear).toHaveBeenCalledTimes(1);
    } else {
      await waitFor(() => expect(h.nav.push).toHaveBeenCalledWith('/orders'));
      expect(h.clear).not.toHaveBeenCalled();
      expect(screen.queryByText('AB1')).toBeNull();
    }
  });

  describe('paying the easy-pay way', () => {
    beforeEach(() => {
      h.api.post.mockResolvedValue({ success: true, data: { payUrl: 'https://gateway.test/casher/1' } });
      vi.spyOn(console, 'error').mockImplementation(() => {});
    });

    it('keeps Alipay scan links on site until the exact order is paid', async () => {
      h.api.post.mockResolvedValue({ success: true, data: { payUrl: 'https://qr.alipay.com/example', amount: '168.00' } });
      render(<CheckoutPage />);
      await pressPay();
      expect(await screen.findByRole('img', { name: '支付宝付款二维码' })).toBeTruthy();
      expect(screen.getByText('¥168.00')).toBeTruthy();
      const button = screen.getByText('我已付款，查询结果');
      for (const [id, paymentStatus] of [['ord_1', 'PENDING'], ['other', 'PAID'], ['ord_1', 'PAID']]) {
        expect(h.nav.push).not.toHaveBeenCalled();
        h.api.get.mockResolvedValueOnce({ success: true, data: { id, paymentStatus } });
        await act(async () => { button.click(); });
      }
      expect(h.nav.push).toHaveBeenCalledWith('/payment/success?orderId=ord_1');
      expect(h.orders.createOrder).toHaveBeenCalledTimes(1);
      expect(h.toast).not.toHaveBeenCalled();
    });

    it('opens the gateway page on the easy-pay route, for the order just made', async () => {
      render(<CheckoutPage />);
      await pressPay();

      await waitFor(() => expect(h.api.post).toHaveBeenCalledTimes(1));
      expect(h.api.post).toHaveBeenCalledWith('/payments/epay/session', { orderId: 'ord_1' });
      // not through the card route, which knows nothing of this way of paying
      expect(h.payment.createSession).not.toHaveBeenCalled();
      expect(h.payment.createIntent).not.toHaveBeenCalled();
    });

    it('tells the shopper the store takes no payment yet, instead of "something went wrong"', async () => {
      h.api.post.mockResolvedValue(NOT_CONFIGURED);
      render(<CheckoutPage />);
      await pressPay();

      await waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
      expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({
        title: '下单失败',
        description: '店铺尚未开通付款，请稍后再试或联系客服。',
      }));
    });

    it('gives the gateway\'s own reason when it is something else', async () => {
      h.api.post.mockResolvedValue({ success: false, error: { code: 'EPAY_GATEWAY_ERROR', message: 'Easy-pay gateway unreachable' } });
      render(<CheckoutPage />);
      await pressPay();

      await waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
      expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Easy-pay gateway unreachable' }));
    });
  });

  describe('a store that takes no payment at all', () => {
    it('says so instead of showing a form that can only fail', async () => {
      h.payment.getAvailableMethods.mockResolvedValue({ success: true, data: [] });
      render(<CheckoutPage />);

      await waitFor(() => expect(screen.getByText('暂时无法付款')).toBeInTheDocument());
      expect(screen.queryByText('pay')).not.toBeInTheDocument();
      expect(screen.getByText('店铺尚未开通付款，请稍后再试或联系客服。')).toBeInTheDocument();
    });

    it('shows the form as before when the list of ways to pay could not be read', async () => {
      render(<CheckoutPage />);
      expect(await screen.findByText('pay')).toBeInTheDocument();
    });

    it('shows the form when there is a way to pay', async () => {
      h.payment.getAvailableMethods.mockResolvedValue({ success: true, data: [{ name: 'epay', displayName: 'Alipay / WeChat Pay' }] });
      render(<CheckoutPage />);

      // The page draws itself again when the answer arrives; the form must be there after it.
      await waitFor(() => expect(screen.getByText('pay')).toBeInTheDocument());
    });
  });
});
