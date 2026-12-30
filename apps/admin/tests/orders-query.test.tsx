// @vitest-environment jsdom
import { act, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { ordersApi } from '../lib/api';
import { useOrders, useOrderStats, useResolvePaymentReview, useRecordManualPayment, useDeliverOrder } from '../lib/hooks/use-api';
import { advancedOrderKey, orderRefundBalancesKey } from '../lib/order-query-keys';

const transport = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('shared/api/create-client', async importOriginal => ({ ...await importOriginal<typeof import('shared/api/create-client')>(), createAdminClient: () => ({ get: transport.get }) }));

it('passes independent dimensions to the list and server counts', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const get = transport.get.mockResolvedValue({ success: true, data: { items: [], page: 1, limit: 20, total: 0, totalPages: 0 } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const container = document.createElement('div'), root = createRoot(container);
  const dimensions = { unitStatus: 'READY', shipmentStatus: 'PENDING', refundStatus: 'PENDING', promotionStatus: 'CONSUMED' } as const;
  function Probe() {
    useOrders({ ...dimensions, page: 1, limit: 20, statuses: 'PENDING,PROCESSING', search: 'buyer', customerId: 'customer-1', paymentStatus: 'UNPAID', paymentReview: 'required', sortBy: 'totalAmount', sortOrder: 'asc' }, () => ({ createdFrom: '2026-10-13T16:00:00.000Z', createdTo: '2026-10-14T16:00:00.000Z' }));
    useOrderStats(dimensions);
    return null;
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
    expect(get).toHaveBeenCalledWith('/admin/orders', { params: { ...dimensions, page: 1, limit: 20, status: undefined, statuses: 'PENDING,PROCESSING', search: 'buyer', customerId: 'customer-1', paymentStatus: 'UNPAID', paymentReview: 'required', sortBy: 'totalAmount', sortOrder: 'asc', createdFrom: '2026-10-13T16:00:00.000Z', createdTo: '2026-10-14T16:00:00.000Z' } });
    expect(get).toHaveBeenCalledWith('/admin/orders/stats', { params: dimensions });
  } finally { await act(async () => root.unmount()); client.clear(); get.mockReset(); vi.unstubAllGlobals(); }
});
it.each(['review', 'manual', 'deliver'])('refreshes the affected order projections after %s changes', async operation => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false }, mutations: { retry: false } } });
  client.setQueryData(['order-stats'], { paymentReviewCount: 1 });
  client.setQueryData(['admin-dashboard'], { paidSales: 0 });
  const advancedKey = advancedOrderKey('one'), refundKey = orderRefundBalancesKey('one');
  const before = { status: 'WAITING_FUNDS', requiresReview: true };
  const after = operation === 'manual' ? { status: 'READY', requiresReview: false } : { status: 'WAITING_FUNDS', requiresReview: false };
  const beforeRefunds = { captures: [] }, afterRefunds = { captures: operation === 'manual' ? ['capture'] : [] };
  const readAdvanced = vi.fn(async () => after), readRefunds = vi.fn(async () => afterRefunds);
  client.setQueryData(advancedKey, before);
  client.setQueryData(refundKey, beforeRefunds);
  client.setQueryData(advancedOrderKey('other'), before);
  client.setQueryData(orderRefundBalancesKey('other'), beforeRefunds);
  const spies = [vi.spyOn(ordersApi, 'resolvePaymentReview'), vi.spyOn(ordersApi, 'recordManualPayment'), vi.spyOn(ordersApi, 'deliverOrder')];
  for (const spy of spies) spy.mockResolvedValue({ success: true, data: {} } as any);
  const container = document.createElement('div'), root = createRoot(container);
  let mutate: () => Promise<unknown>;
  function Probe() {
    const review = useResolvePaymentReview(), manual = useRecordManualPayment(), deliver = useDeliverOrder();
    useQuery({ queryKey: advancedKey, queryFn: readAdvanced });
    useQuery({ queryKey: refundKey, queryFn: readRefunds });
    const trigger = () => operation === 'review' ? review.mutateAsync({ id: 'one', paymentId: 'payment', outcome: 'NOT_CHARGED', reference: 'proof' }) : operation === 'manual' ? manual.mutateAsync({ id: 'one', reference: 'proof' }) : deliver.mutateAsync('one');
    useEffect(() => { mutate = trigger; });
    return null;
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Probe /></QueryClientProvider>));
    await act(async () => { await mutate(); });
    expect(client.getQueryState(['order-stats'])?.isInvalidated).toBe(true);
    if (operation !== 'deliver') {
      expect(client.getQueryState(['admin-dashboard'])?.isInvalidated).toBe(true);
      expect(readAdvanced).toHaveBeenCalledTimes(1);
      expect(readRefunds).toHaveBeenCalledTimes(1);
      expect(client.getQueryData(advancedKey)).toEqual(after);
      expect(client.getQueryData(refundKey)).toEqual(afterRefunds);
    }
    expect(client.getQueryState(advancedOrderKey('other'))?.isInvalidated).toBe(false);
    expect(client.getQueryState(orderRefundBalancesKey('other'))?.isInvalidated).toBe(false);
  } finally { await act(async () => root.unmount()); client.clear(); spies.forEach(spy => spy.mockRestore()); vi.unstubAllGlobals(); }
});
