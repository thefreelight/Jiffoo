import React from 'react';
import { render, screen, fireEvent, within, waitFor, cleanup } from '@testing-library/react';
import { afterEach, beforeEach, it, vi, expect } from 'vitest';
import { OrdersPage } from '@shop-themes/bokmoo/src/components/OrdersPage';
import type { OrdersPageProps } from 'shared/src/types/theme';
import Page from '@/app/[locale]/orders/page';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  cancel: vi.fn(),
  pay: vi.fn(),
  methods: vi.fn(),
  go: vi.fn(),
  t: (key: string) => key,
}));
vi.mock('@/lib/api', () => ({
  ordersApi: { getOrders: api.list, cancelOrder: api.cancel },
  paymentApi: { getAvailableMethods: api.methods, createSession: api.pay },
  apiClient: {},
}));
vi.mock('@/lib/themes/provider', () => ({ useShopTheme: () => ({ theme: { components: { OrdersPage } } }) }));
vi.mock('@/hooks/use-localized-navigation', () => ({
  useLocalizedNavigation: () => ({ locale: 'zh-Hans', getHref: (p: string) => '/zh-Hans' + p, push: api.go }),
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock('shared/src/i18n/react', () => ({ useT: () => api.t }));
const order = {
  id: 'order-internal',
  orderNumber: 'JF001',
  createdAt: '2026-12-20T01:00:00Z',
  status: 'PENDING',
  paymentStatus: 'PENDING',
  currency: 'USD',
  totalAmount: 32.4,
  appliedDiscounts: [
    { kind: 'promotion', amount: 4, slug: 'claim-christmas-2026' },
    { kind: 'affiliate', amount: 3.6 },
  ],
  items: [{ id: 'i', quantity: 1, productId: 'odoo-product-7', productName: 'Card' }],
  shipments: [],
};
const props = {
  orders: [order],
  isLoading: false,
  currentPage: 1,
  totalPages: 1,
  onOrderClick: vi.fn(),
  onCancelOrder: vi.fn(),
  locale: 'zh-Hans',
} as unknown as OrdersPageProps;
beforeEach(() => {
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  api.list.mockResolvedValue({ success: true, data: { items: [order], totalPages: 3 } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it('copies the actual order number and displays each applied discount separately', async () => {
  const writeText = vi.fn();
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  render(<OrdersPage {...props} />);
  expect(screen.getByText('$32.40')).toBeTruthy();
  expect(screen.getByText(/圣诞券.*4.00/)).toBeTruthy();
  expect(screen.getByText(/推广码.*3.60/)).toBeTruthy();
  fireEvent.click(screen.getByLabelText('复制订单号'));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('JF001'));
  fireEvent.click(screen.getByText('订单号 JF001'));
  expect(props.onOrderClick).toHaveBeenCalledWith(order.id);
});
it('paginates and resets the page for status and text filters', async () => {
  render(<Page />);
  fireEvent.click(await screen.findByLabelText('下一页'));
  await waitFor(() => expect(api.list).toHaveBeenCalledWith(expect.objectContaining({ page: 2 })));
  fireEvent.click(screen.getByRole('button', { name: '已发货' }));
  await waitFor(() =>
    expect(api.list).toHaveBeenCalledWith(expect.objectContaining({ page: 1, statusGroup: 'shipped' }))
  );
  fireEvent.click(screen.getByLabelText('搜索订单号或商品'));
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'JF007' } });
  await waitFor(() =>
    expect(api.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: 'JF007', page: 1, statusGroup: 'shipped' })
    )
  );
});
it('waits for in-page confirmation and cancels only the chosen order', async () => {
  api.cancel.mockResolvedValue({ success: true });
  render(<Page />);
  fireEvent.click(await screen.findByText('取消订单'));
  const dialog = screen.getByRole('dialog');
  expect(dialog.textContent).toContain('JF001');
  expect(api.cancel).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByText('返回'));
  expect(api.cancel).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('取消订单'));
  fireEvent.click(within(screen.getByRole('dialog')).getByText('取消订单'));
  await waitFor(() => expect(api.cancel).toHaveBeenCalledTimes(1));
  expect(api.cancel).toHaveBeenCalledWith(order.id, 'Cancelled by user');
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
});
it('resumes the same order only after method selection and shows gateway failures', async () => {
  api.methods.mockResolvedValue({
    success: true,
    data: [{ name: 'stripe', displayName: 'Stripe', supportedCurrencies: ['USD'] }],
  });
  api.pay.mockResolvedValue({ success: false, error: { message: 'Payment unavailable' } });
  render(<Page />);
  fireEvent.click(await screen.findByText('继续付款'));
  const method = await screen.findByText('Stripe');
  expect(api.pay).not.toHaveBeenCalled();
  fireEvent.click(method);
  expect((await screen.findByRole('alert')).textContent).toBe('Payment unavailable');
  expect(api.pay).toHaveBeenCalledWith(expect.objectContaining({ paymentMethod: 'stripe', orderId: order.id }));
});
it('keeps paid orders out of cancellation and payment, and shows tracking details', () => {
  const data = {
    ...order,
    status: 'SHIPPED',
    paymentStatus: 'PAID',
    shipments: [{ carrierName: 'SF', trackingNumber: 'TEST123', trackingUrl: 'javascript:bad' }],
  };
  render(<OrdersPage {...props} orders={[data] as unknown as OrdersPageProps['orders']} />);
  expect(screen.queryByText('取消订单')).toBeNull();
  expect(screen.queryByText('继续付款')).toBeNull();
  fireEvent.click(screen.getByText('查看物流'));
  expect(screen.getByText(/TEST123/)).toBeTruthy();
  expect(screen.queryByRole('link', { name: /查看物流/ })).toBeNull();
});

it('renders a standalone destination flag and falls back for unavailable or mixed destinations', () => {
  const plans = (destinations: string[]) => [{
    ...order,
    items: [{
      ...order.items[0],
      productId: 'boss-JP-5gb',
      productName: 'Japan eSIM',
      variantAttributes: { esim: { destinations } },
    }],
  }] as unknown as OrdersPageProps['orders'];
  const { container, rerender } = render(<OrdersPage {...props} orders={plans(['JP'])} />);
  const flag = container.querySelector('img.bo-order-flag')!;
  expect(flag.getAttribute('src')).toBe('/flags/jp.svg');
  expect(container.querySelector('.bo-thumb')).toBeNull();
  fireEvent.error(flag);
  expect(container.querySelector('.bo-thumb svg')).toBeTruthy();
  rerender(<OrdersPage {...props} orders={plans(['FR'])} />);
  expect(container.querySelector('img.bo-order-flag')).toBeTruthy();
  rerender(<OrdersPage {...props} orders={plans(['FR', 'DE'])} />);
  expect(container.querySelector('img.bo-order-flag')).toBeNull();
});
