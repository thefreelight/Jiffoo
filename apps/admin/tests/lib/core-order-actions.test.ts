import { beforeEach, describe, expect, it, vi } from 'vitest';
import { availableCoreOrderActions, submitCoreOrderAction, type CoreAdminOrder } from '../../lib/core-order-actions';

const post = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api/client', () => ({ apiClient: { post } }));

const order = { id: 'order-1', status: 'PENDING', paymentStatus: 'PENDING', items: [] } as unknown as CoreAdminOrder;
const empty = { reference: '', tracking: '', idempotencyKey: '' };
beforeEach(() => post.mockReset());

describe('Core Admin order operations', () => {
  it('uses the server offer and requires a reference to record an existing receipt', () => {
    expect(availableCoreOrderActions(order)).not.toContainEqual({ kind: 'record' });
    const offered = { ...order, canRecordManualPayment: true };
    expect(() => submitCoreOrderAction(offered, { kind: 'record' }, empty)).toThrow(/required details/);
    expect(post).not.toHaveBeenCalled();
    submitCoreOrderAction(offered, { kind: 'record' }, { ...empty, reference: '  receipt-1  ' });
    expect(post).toHaveBeenCalledExactlyOnceWith('/admin/orders/order-1/record-manual-payment', { reference: 'receipt-1' });
  });

  it('records a completed offline refund using the same evidence and request identity on retry', () => {
    const paid = { ...order, status: 'PROCESSING', paymentStatus: 'PAID', canRefundOrder: true };
    expect(() => submitCoreOrderAction(paid, { kind: 'refund' }, { ...empty, reference: 'refund-receipt' })).toThrow(/idempotency key/);
    const input = { ...empty, reference: 'refund-receipt', idempotencyKey: 'refund-request-1' };
    submitCoreOrderAction(paid, { kind: 'refund' }, input);
    submitCoreOrderAction(paid, { kind: 'refund' }, input);
    expect(post.mock.calls).toEqual(Array(2).fill(['/admin/orders/order-1/refund', {
      reference: 'refund-receipt', idempotencyKey: 'refund-request-1',
    }]));
  });

  it('keeps a review bound to the exact unresolved payment', () => {
    const needsReview = { ...order, paymentReviews: [{ paymentId: 'review-1', status: 'REQUIRES_REVIEW', amount: 12.5, currency: 'USD' }] };
    expect(() => submitCoreOrderAction(needsReview, { kind: 'review-paid', paymentId: 'other-payment' }, {
      ...empty, reference: 'provider-receipt',
    })).toThrow(/no longer available/);
    expect(post).not.toHaveBeenCalled();
    submitCoreOrderAction(needsReview, { kind: 'review-paid', paymentId: 'review-1' }, {
      ...empty, reference: 'provider-receipt',
    });
    expect(post).toHaveBeenCalledExactlyOnceWith('/admin/orders/order-1/confirm-review-payment', {
      paymentId: 'review-1', reference: 'provider-receipt',
    });
  });
});
