import { customerAdvancedOrderProjection, fulfillmentUnitProjection } from 'shared/src/advanced-orders';
import type { z } from 'zod';
import type { Order } from './checkout-types';

// The customer route omits administrative payment identities. Only keep fields this view needs.
export const customerOrderProgress = customerAdvancedOrderProjection.pick({ orderId: true, currency: true, evidence: true, shipments: true }).extend({
  dimensions: customerAdvancedOrderProjection.shape.dimensions.pick({ payment: true }).extend({
    payment: customerAdvancedOrderProjection.shape.dimensions.shape.payment.strip(),
  }).strip(),
  paymentAttempts: customerAdvancedOrderProjection.shape.paymentAttempts.element.pick({ status: true, eligibleForResume: true }).strip().array(),
  units: fulfillmentUnitProjection.pick({
    unitId: true, orderItemId: true, ordinal: true, kind: true, status: true, discountMinor: true, merchandiseNetMinor: true, itemTaxMinor: true,
  }).strip().array(),
}).strip();

export type CustomerOrderProgress = z.infer<typeof customerOrderProgress>;

export function matchCustomerOrderProgress(order: Pick<Order, 'id' | 'currency'>, value: unknown) {
  const parsed = customerOrderProgress.safeParse(value);
  return parsed.success && parsed.data.orderId === order.id && parsed.data.currency === order.currency ? parsed.data : undefined;
}

export function projectCustomerOrder(order: Order, progress?: CustomerOrderProgress): Order {
  if (progress?.evidence !== 'UNIT_LEVEL') return order;
  const { payment } = progress.dimensions;
  const unitLines = new Map(progress.units.map(unit => [unit.unitId, unit.orderItemId]));
  const shipments = progress.shipments.map(({ unitIds, ...shipment }) => {
    const quantities = new Map<string, number>();
    for (const unitId of unitIds) {
      const line = unitLines.get(unitId);
      if (line) quantities.set(line, (quantities.get(line) ?? 0) + 1);
    }
    return { ...shipment, items: Array.from(quantities, ([orderItemId, quantity]) => ({ id: orderItemId, orderItemId, quantity })) };
  });
  return {
    ...order,
    paymentStatus: payment.status,
    unpaidExpiresAt: payment.deadline,
    paymentAttemptState: progress.paymentAttempts[0]?.status ?? null,
    shipments,
  };
}
