import type { Order } from './checkout-types';

export function paymentResult(order: Pick<Order, 'paymentStatus' | 'paymentAttemptState' | 'status'> & Partial<Pick<Order, 'paymentInstructions'>>) {
  if (order.status === 'CANCELLED') return order.paymentStatus === 'REFUNDED' ? 'refunded' : 'cancelled';
  if (order.paymentStatus === 'NOT_REQUIRED') return 'no-payment';
  if (order.status !== 'PENDING' && order.paymentStatus === 'PAID') return 'paid';
  if (order.paymentAttemptState === 'UNKNOWN' || order.paymentAttemptState === 'REQUIRES_REVIEW') return 'pending';
  if (order.paymentStatus === 'REFUNDED') return 'refunded';
  if (order.paymentStatus === 'PAID') return 'paid';
  if (order.paymentStatus === 'FAILED') return 'cancelled';
  return order.status === 'PENDING' && order.paymentStatus === 'PENDING' && order.paymentAttemptState === 'PENDING' && order.paymentInstructions?.trim() ? 'manual' : 'pending';
}

export const paymentPollDelay = () => 5_000;
