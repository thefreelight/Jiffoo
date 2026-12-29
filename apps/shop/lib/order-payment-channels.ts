import { orderPaymentChannels, type OrderPaymentChannels } from 'shared/src/advanced-orders';
import type { Order } from './checkout-types';

export type OrderPaymentChoices = Pick<OrderPaymentChannels, 'channels' | 'recovery'>;

export function canReadOrderPaymentChannels(order: Pick<Order, 'status' | 'paymentStatus'>) {
  return order.status === 'PENDING' && ['PENDING', 'FAILED'].includes(order.paymentStatus);
}

export function matchOrderPaymentChannels(order: Pick<Order, 'id' | 'currency'>, response: unknown): OrderPaymentChoices | undefined {
  const result = orderPaymentChannels.safeParse(response);
  if (!result.success || result.data.orderId !== order.id || result.data.currency !== order.currency) return;
  return { channels: result.data.channels, recovery: result.data.recovery };
}
