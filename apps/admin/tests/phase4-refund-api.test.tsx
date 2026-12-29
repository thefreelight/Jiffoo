// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import fixtures from '../../../packages/shared/contracts/phase4.fixtures.json';
import { OrderRefundsPanel } from '../components/orders/OrderRefundsPanel';
import { ordersApi } from '../lib/api';

vi.mock('shared/src/i18n/react', () => ({ useLocale: () => 'en' }));

it('records a partial offline refund against the capture and preserves the pending reservation display', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const balances = vi.spyOn(ordersApi, 'refundBalances').mockResolvedValue({ captures: fixtures.refundQuery.data.captures as Awaited<ReturnType<typeof ordersApi.refundBalances>>['captures'] });
  const record = vi.spyOn(ordersApi, 'recordCaptureRefund').mockResolvedValue(undefined);
  const button = (name: string) => [...container.querySelectorAll('button')].find(element => element.textContent === name)!;
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><OrderRefundsPanel id="order-fixture" onRefresh={vi.fn()} /></QueryClientProvider>));
    await vi.waitFor(() => expect(container.textContent).toContain('Remaining refundable11.80 USD'));
    expect(container.textContent).toContain('Reserved / pending5.00 USD');
    expect(button('Request provider refund')).toBeUndefined();
    await act(async () => button('Record offline refund').click());
    container.querySelector<HTMLInputElement>('input[name="amount"]')!.value = '2.25';
    container.querySelector<HTMLInputElement>('input[name="reference"]')!.value = 'fixture-receipt';
    container.querySelector<HTMLInputElement>('input[name="referenceNamespace"]')!.value = 'fixture-ledger';
    await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(record).toHaveBeenCalledExactlyOnceWith('order-fixture', { captureId: 'capture-fixture', currency: 'USD', amount: '225',
      reference: 'fixture-receipt', referenceNamespace: 'fixture-ledger', reason: undefined }, expect.any(String));
    expect(balances).toHaveBeenCalledWith('order-fixture');
  } finally { await act(async () => root.unmount()); client.clear(); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); }
});

it('shows provider refund only on a compatible capture and checks the original request', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const capture = fixtures.refundQuery.data.captures[0] as Awaited<ReturnType<typeof ordersApi.refundBalances>>['captures'][0];
  vi.spyOn(ordersApi, 'refundBalances').mockResolvedValue({ captures: [{ ...capture, canRequestProviderRefund: true },
    { ...capture, captureId: 'another-capture', canRequestProviderRefund: false }] });
  const request = vi.spyOn(ordersApi, 'requestProviderRefund').mockResolvedValue({ request: { id: 'provider-request', refundId: 'refund-id', status: 'UNKNOWN' } });
  const check = vi.spyOn(ordersApi, 'providerRefundRequest').mockResolvedValue({ request: { id: 'provider-request', refundId: 'refund-id', status: 'SUCCEEDED' } });
  const buttons = (name: string) => [...container.querySelectorAll('button')].filter(element => element.textContent === name);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><OrderRefundsPanel id="order-fixture" onRefresh={vi.fn()} /></QueryClientProvider>));
    await vi.waitFor(() => expect(buttons('Request provider refund')).toHaveLength(1));
    await act(async () => buttons('Request provider refund')[0].click());
    container.querySelector<HTMLInputElement>('input[name="amount"]')!.value = '1.20';
    expect(container.querySelector('input[name="reference"]')).toBeNull();
    await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(request).toHaveBeenCalledExactlyOnceWith('order-fixture', { captureId: capture.captureId, amount: '120', currency: 'USD', reason: undefined }, expect.any(String));
    await act(async () => buttons('Check original request')[0].click());
    expect(check).toHaveBeenCalledExactlyOnceWith('order-fixture', 'provider-request');
    expect(request).toHaveBeenCalledTimes(1);
  } finally { await act(async () => root.unmount()); client.clear(); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); }
});
