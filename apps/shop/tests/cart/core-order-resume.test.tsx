import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ShopOrderListItemDTO } from 'shared';
import { OrderActionDialog } from '../../app/[locale]/orders/order-action';

const apis = vi.hoisted(() => ({ getOrder: vi.fn(), getAvailableMethods: vi.fn(), resumePayment: vi.fn() }));
vi.mock('@/lib/api', () => ({
  apiClient: {},
  ordersApi: { getOrder: apis.getOrder },
  paymentApi: { getAvailableMethods: apis.getAvailableMethods },
}));
vi.mock('@/lib/self-hosted-checkout', async (load) => ({
  ...await load<typeof import('../../lib/self-hosted-checkout')>(),
  coreCheckout: { resumePayment: apis.resumePayment },
}));
vi.mock('@/hooks/use-localized-navigation', () => ({ useLocalizedNavigation: () => ({ locale: 'en' }) }));

const order = { id: 'order-1', orderNumber: 'TEST-1', currency: 'USD', totalAmount: 12.5, status: 'PENDING', paymentStatus: 'PENDING' } as ShopOrderListItemDTO;
const dialogMethods = new Map<string, PropertyDescriptor | undefined>();

function openPayment() {
  vi.stubEnv('NEXT_PUBLIC_JIFFOO_DEPLOYMENT', 'self-hosted');
  const prototype = HTMLDialogElement.prototype;
  for (const [name, handler] of [
    ['showModal', function (this: HTMLDialogElement) { this.setAttribute('open', ''); }],
    ['close', function (this: HTMLDialogElement) { this.removeAttribute('open'); }],
  ] as const) {
    dialogMethods.set(name, Object.getOwnPropertyDescriptor(prototype, name));
    Object.defineProperty(prototype, name, { configurable: true, value: handler });
  }
  render(<OrderActionDialog action={{ kind: 'pay', order }} onClose={vi.fn()} onCancelled={vi.fn()} />);
}

afterEach(() => {
  cleanup();
  for (const [name, descriptor] of dialogMethods) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, name);
  }
  dialogMethods.clear();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe('resuming a self-hosted order', () => {
  it('waits for the owned order and reuses its existing payment action', async () => {
    apis.getOrder.mockResolvedValueOnce({ success: true, data: { ...order, paymentAttemptState: 'PENDING' } });
    apis.resumePayment.mockResolvedValueOnce({ success: true, data: { action: { type: 'instructions', text: 'Use the existing reference.' } } });
    openPayment();

    const button = screen.getByRole('button', { name: 'Continue payment' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await screen.findByText('Use the existing reference.');

    expect(apis.getAvailableMethods).not.toHaveBeenCalled();
    expect(apis.resumePayment).toHaveBeenCalledExactlyOnceWith({
      orderId: order.id,
      returnUrl: `${window.location.origin}/en/orders/order-1?payment=return`,
      cancelUrl: `${window.location.origin}/en/orders/order-1?payment=cancel`,
    });
  });

  it.each(['UNKNOWN', 'CREATING', 'REQUIRES_REVIEW'] as const)('does not resume a %s attempt', async (paymentAttemptState) => {
    apis.getOrder.mockResolvedValueOnce({ success: true, data: { ...order, paymentAttemptState } });
    openPayment();

    await screen.findByRole('alert');
    const button = screen.getByRole('button', { name: 'Continue payment' });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(apis.resumePayment).not.toHaveBeenCalled();
  });
});
