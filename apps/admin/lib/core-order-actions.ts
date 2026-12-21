import type { AdminOrderDetailDTO } from 'shared';
import { apiClient } from './api/client';

export type CoreAdminOrder = AdminOrderDetailDTO & {
  canRecordManualPayment?: boolean;
  canRefundOrder?: boolean;
  paymentReviews?: Array<{ paymentId: string; status: string; amount: number; currency: string }>;
  refundResolutions?: Array<{
    paymentId: string; providerPaymentId: string; status: 'pending' | 'resolved'; amount: number; currency: string;
  }>;
};

export type CoreOrderAction =
  | { kind: 'ship' | 'deliver' | 'record' | 'cancel' | 'refund' }
  | { kind: 'review-paid' | 'review-not-charged'; paymentId: string }
  | { kind: 'required-refund'; paymentId: string; providerPaymentId: string };

export function availableCoreOrderActions(order: CoreAdminOrder): CoreOrderAction[] {
  const actions: CoreOrderAction[] = [];
  if (order.status === 'PROCESSING' && !order.shipments?.length) actions.push({ kind: 'ship' });
  if (order.status === 'SHIPPED') actions.push({ kind: 'deliver' });
  if (['PENDING', 'CANCELLED'].includes(order.status) && order.canRecordManualPayment) actions.push({ kind: 'record' });
  if (order.status === 'PENDING') actions.push({ kind: 'cancel' });
  if (order.canRefundOrder && order.paymentStatus === 'PAID' &&
      ['PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED'].includes(order.status)) actions.push({ kind: 'refund' });
  for (const payment of order.paymentReviews ?? []) {
    if (payment.status !== 'REQUIRES_REVIEW') continue;
    actions.push({ kind: 'review-paid', paymentId: payment.paymentId }, { kind: 'review-not-charged', paymentId: payment.paymentId });
  }
  for (const refund of order.refundResolutions ?? []) {
    if (refund.status === 'pending') actions.push({
      kind: 'required-refund', paymentId: refund.paymentId, providerPaymentId: refund.providerPaymentId,
    });
  }
  return actions;
}

export function submitCoreOrderAction(order: CoreAdminOrder, action: CoreOrderAction, input: {
  reference: string; tracking: string; idempotencyKey: string;
}) {
  const eligible = availableCoreOrderActions(order).some(candidate =>
    candidate.kind === action.kind &&
    (!('paymentId' in action) || 'paymentId' in candidate && candidate.paymentId === action.paymentId) &&
    (!('providerPaymentId' in action) || 'providerPaymentId' in candidate && candidate.providerPaymentId === action.providerPaymentId));
  if (!eligible) throw new Error('This action is no longer available for the order.');
  const base = `/admin/orders/${encodeURIComponent(order.id)}`;
  const reference = input.reference.trim();
  if (!reference && action.kind !== 'deliver') throw new Error('Enter the required details.');
  if ((action.kind === 'refund' || action.kind === 'required-refund') && !input.idempotencyKey) {
    throw new Error('A refund record requires an idempotency key.');
  }

  switch (action.kind) {
    case 'ship':
      if (!input.tracking.trim()) throw new Error('Enter the tracking number.');
      return apiClient.post(`${base}/ship`, {
        carrier: reference, trackingNumber: input.tracking.trim(),
        items: order.items.map(item => ({ orderItemId: item.id, quantity: item.quantity })),
      });
    case 'deliver': return apiClient.post(`${base}/deliver`, {});
    case 'record': return apiClient.post(`${base}/record-manual-payment`, { reference });
    case 'cancel': return apiClient.post(`${base}/cancel`, { cancelReason: reference });
    case 'refund': return apiClient.post(`${base}/refund`, { reference, idempotencyKey: input.idempotencyKey });
    case 'review-paid': return apiClient.post(`${base}/confirm-review-payment`, { paymentId: action.paymentId, reference });
    case 'review-not-charged': return apiClient.post(`${base}/close-review-payment`, { paymentId: action.paymentId, reference });
    case 'required-refund': return apiClient.post(`${base}/refund-required-payment`, {
      paymentId: action.paymentId, providerPaymentId: action.providerPaymentId, reference, idempotencyKey: input.idempotencyKey,
    });
  }
}
