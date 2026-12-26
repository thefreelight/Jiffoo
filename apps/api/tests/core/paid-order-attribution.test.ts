import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { paidOrderItems } from '@/core/shared/paid-order';
import { parseEventPayload } from '@jiffoo/shared';

describe('Trusted affiliate monetary facts', () => {
  const line = { id: 'line', productId: 'product', variantId: 'variant', quantity: 3,
    unitPrice: new Prisma.Decimal('19.99'), lineTotal: new Prisma.Decimal('49.97'),
    fulfillmentData: null, catalogSnapshot: {} };

  it('publishes stored merchandise amounts rather than recomputing list price times quantity', () => {
    const [item] = paidOrderItems([line]);
    expect(item.merchandiseAmount).toBe('49.97');
    expect(item.unitPrice * item.quantity).not.toBe(Number(item.merchandiseAmount));
    expect(paidOrderItems([{ ...line, lineTotal: new Prisma.Decimal('1') }])[0].merchandiseAmount).toBe('1.00');
  });

  it('retains only the canonical attribution and exact monetary snapshot in paid events', () => {
    const attribution = { installationId: 'installation', pluginSlug: 'provider', reference: 'opaque', capturedAt: '2026-11-11T00:00:00.000Z' };
    const event = { orderId: 'order', userId: 'customer', order: { id: 'order', userId: 'customer',
      customerEmail: null, totalAmount: 61.97, currency: 'USD', subtotalAmount: '49.97', shippingAmount: '10.00',
      taxAmount: '2.00', attribution, items: paidOrderItems([line]) }, payment: {}, metadata: {} };
    expect(parseEventPayload('order.paid', 1, event).order.attribution).toEqual(attribution);
    expect(() => parseEventPayload('order.paid', 1, { ...event, order: { ...event.order, attribution: { ...attribution, partnerId: 'forged' } } })).toThrow();
    expect(() => parseEventPayload('order.paid', 1, { ...event, order: { ...event.order, subtotalAmount: 'NaN' } })).toThrow();
  });

  it('makes missing merchandise allocation explicit for refunds', () => {
    const refund = { id: 'order', orderId: 'order', userId: 'customer', refundId: 'refund',
      amount: 10, currency: 'USD', fullyRefunded: false, merchandiseAllocation: 'unallocated' as const };
    expect(parseEventPayload('order.refunded', 1, refund).merchandiseAllocation).toBe('unallocated');
    expect(() => parseEventPayload('order.refunded', 1, { ...refund, merchandiseAllocation: undefined })).toThrow();
  });
});
