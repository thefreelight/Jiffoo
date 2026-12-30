import { beforeEach, expect, it, vi } from 'vitest';
import type { OrderRefundCommand } from 'shared/src/advanced-orders';
import { sendAdvancedOfflineRefund } from '../lib/advanced-order-api';

const transport = vi.hoisted(() => ({ post: vi.fn() }));
vi.mock('@/lib/api', () => ({
  apiClient: { post: transport.post },
  ordersApi: {},
  unwrapApiResponse: <T>(response: { data: T }) => response.data,
}));

const receipt = Object.freeze({ reference: 'receipt-42', referenceNamespace: 'offline-ledger' });
const headers = { headers: { 'Idempotency-Key': 'original-refund-key' } };
const completed = {
  id: 'refund-one', orderId: 'order-one', captureId: 'capture-one', currency: 'USD',
  reference: receipt.reference, origin: 'OFFLINE_RECORDED', status: 'COMPLETED',
};

beforeEach(() => transport.post.mockReset());

it('replays the same item and shipping allocation command with the original receipt and idempotency key', async () => {
  const command: OrderRefundCommand = {
    mode: 'PARTIAL', captureId: 'capture-one', reason: 'External settlement',
    allocations: [
      { kind: 'ITEM_MERCHANDISE', unitId: 'unit-one', orderItemId: 'item-one', amountMinor: '125' },
      { kind: 'SHIPPING', amountMinor: '75' },
    ],
  };
  const refund = { ...completed, amount: '200', mode: 'PARTIAL' };
  transport.post.mockRejectedValueOnce(new Error('Transfer status unknown'))
    .mockResolvedValueOnce({ data: { refund, replayed: true } });

  const record = () => sendAdvancedOfflineRefund('order-one', 'USD', command, 'original-refund-key', receipt);
  await expect(record()).rejects.toThrow('Transfer status unknown');
  await expect(record()).resolves.toEqual(refund);

  const expected = ['/admin/orders/order-one/refunds', {
    captureId: 'capture-one', currency: 'USD', mode: 'PARTIAL', reason: 'External settlement',
    amount: '200', allocations: [
      { kind: 'ITEM_MERCHANDISE', unitId: 'unit-one', orderItemId: 'item-one', amount: '125' },
      { kind: 'SHIPPING', amount: '75' },
    ], ...receipt,
  }, headers];
  expect(transport.post.mock.calls).toEqual([expected, expected]);
});

it('leaves FULL allocation to Core and rejects an acknowledgement for another capture', async () => {
  const command: OrderRefundCommand = { mode: 'FULL', captureId: 'capture-one' };
  const refund = { ...completed, amount: '400', mode: 'FULL' };
  transport.post.mockResolvedValueOnce({ data: { refund, replayed: false } })
    .mockResolvedValueOnce({ data: { refund: { ...refund, captureId: 'another-capture' }, replayed: false } });

  const record = () => sendAdvancedOfflineRefund('order-one', 'USD', command, 'original-refund-key', receipt);
  await expect(record()).resolves.toEqual(refund);
  expect(transport.post).toHaveBeenNthCalledWith(1, '/admin/orders/order-one/refunds', {
    captureId: 'capture-one', currency: 'USD', mode: 'FULL', reason: undefined, ...receipt,
  }, headers);
  expect(transport.post.mock.calls[0][1]).not.toHaveProperty('amount');
  expect(transport.post.mock.calls[0][1]).not.toHaveProperty('allocations');
  await expect(record()).rejects.toThrow('Unexpected completed offline refund record');
});
