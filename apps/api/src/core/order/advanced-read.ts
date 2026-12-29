import { promotionUnitProvenance, type AdvancedOrderProjection, type CustomerAdvancedOrderProjection } from '@jiffoo/shared';
import { prisma } from '@/config/database';
import { ApiError } from '@/utils/api-errors';
import { decimalToMinor } from '@/core/shared/money';

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export function readAdvancedOrder(orderId: string): Promise<AdvancedOrderProjection> {
  return prisma.$transaction(tx => readAdvancedOrderSnapshot(tx, orderId), { isolationLevel: 'RepeatableRead' });
}

export function readCustomerAdvancedOrder(orderId: string, buyerId: string) {
  return prisma.$transaction(async tx => {
    const owner = await tx.order.findFirst({ where: { id: orderId, userId: buyerId }, select: { id: true } });
    if (!owner) throw new ApiError('NOT_FOUND');
    return customerAdvancedOrder(await readAdvancedOrderSnapshot(tx, orderId));
  }, { isolationLevel: 'RepeatableRead' });
}

export function customerAdvancedOrder({ dimensions, ...order }: AdvancedOrderProjection): CustomerAdvancedOrderProjection {
  return { ...order, dimensions: {
    payment: { status: dimensions.payment.status, deadline: dimensions.payment.deadline },
    fulfillment: dimensions.fulfillment, logistics: dimensions.logistics, refund: dimensions.refund,
  } };
}

export async function readAdvancedOrderSnapshot(tx: Tx, orderId: string): Promise<AdvancedOrderProjection> {
    const order = await tx.order.findUnique({ where: { id: orderId }, include: {
      shippingAddress: { select: { id: true } },
      shipments: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], include: { items: true } },
      items: { orderBy: { id: 'asc' }, select: { id: true, productId: true, variantId: true, quantity: true } },
      payments: { orderBy: [{ attemptNumber: 'desc' }, { id: 'asc' }],
        select: { id: true, paymentMethod: true, attemptNumber: true, status: true, expiresAt: true, sessionId: true, actionJson: true } },
      promotionRedemptions: { orderBy: { promotionId: 'asc' } },
      paymentLedgers: { where: { eventType: 'SUCCEEDED' }, include: { refunds: { include: { allocations: true } } } },
    } });
    if (!order) throw new ApiError('NOT_FOUND');
    const purchased = await tx.fulfillmentUnit.findMany({
      where: { orderId }, orderBy: [{ orderItemId: 'asc' }, { ordinal: 'asc' }], include: { shipments: true },
    });
    const toMinor = (value: { toString(): string }) => BigInt(decimalToMinor(value.toString(), order.currency));
    const capture = order.paymentLedgers.find(row => !row.refundRequired);
    const refunds = capture?.refunds ?? [];
    const refunded = refunds.filter(row => row.status === 'COMPLETED').reduce((amount, row) => amount + toMinor(row.amount), 0n);
    const reserved = refunds.filter(row => row.status === 'PENDING').reduce((amount, row) => amount + toMinor(row.amount), 0n);
    const remaining = (capture ? toMinor(capture.amount) : 0n) - refunded - reserved;
    const counts: AdvancedOrderProjection['dimensions']['fulfillment']['counts'] = {};
    const used = new Map<string, bigint>();
    let unattributed = 0n;
    for (const refund of refunds) if (refund.status === 'PENDING' || refund.status === 'COMPLETED') {
      for (const allocation of refund.allocations) {
        if (allocation.kind === 'UNALLOCATED') unattributed += toMinor(allocation.amount);
        if (allocation.fulfillmentUnitId || ['SHIPPING', 'SHIPPING_TAX', 'ORDER_TAX'].includes(allocation.kind)) {
          const key = (allocation.fulfillmentUnitId ?? '') + ':' + (allocation.kind === 'ORDER_TAX' ? 'SHIPPING_TAX' : allocation.kind);
          used.set(key, (used.get(key) ?? 0n) + toMinor(allocation.amount));
        }
      }
    }
    const funded = order.advancedOrderVersion === 1 && order.status !== 'CANCELLED'
      && ['PAID', 'REFUNDED', 'NOT_REQUIRED'].includes(order.paymentStatus);
    const now = (await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`)[0]!.now;
    const balance = (id: string, kind: string, original: bigint) => {
      const amount = original - (used.get(id + ':' + kind) ?? 0n) - unattributed;
      const bounded = amount > remaining ? remaining : amount;
      return String(bounded > 0n ? bounded : 0n);
    };
    const terms = order.advancedOrderVersion === 1 ? order.checkoutTerms as { shippingNetMinor: string; shippingTaxMinor: string } : null;
    const units = purchased.map(unit => {
      counts[unit.status] = (counts[unit.status] ?? 0) + 1;
      return {
        unitId: unit.id, orderItemId: unit.orderItemId, ordinal: unit.ordinal, kind: unit.kind, status: unit.status, revision: unit.revision,
        grossMinor: String(unit.grossMinor), discountMinor: String(unit.discountMinor), merchandiseNetMinor: String(unit.merchandiseNetMinor), itemTaxMinor: String(unit.itemTaxMinor),
        refundableMerchandiseMinor: balance(unit.id, 'ITEM_MERCHANDISE', unit.merchandiseNetMinor),
        refundableItemTaxMinor: balance(unit.id, 'ITEM_TAX', unit.itemTaxMinor),
        eligibility: {
          start: funded && unit.kind !== 'PHYSICAL' && unit.status === 'READY',
          retry: funded && unit.kind !== 'PHYSICAL' && unit.status === 'FAILED',
          allocateShipment: funded && !!order.shippingAddress && unit.kind === 'PHYSICAL' && unit.status === 'READY' && unit.shipments.every(item => item.releasedAt !== null),
        },
      };
    });
    const byLine = new Map<string, { counts: typeof counts; unitIds: string[] }>();
    for (const unit of units) {
      const line = byLine.get(unit.orderItemId) ?? { counts: {}, unitIds: [] };
      line.counts[unit.status] = (line.counts[unit.status] ?? 0) + 1;
      line.unitIds.push(unit.unitId);
      byLine.set(unit.orderItemId, line);
    }
    return { orderId, currency: order.currency, evidence: order.advancedOrderVersion === 1 ? 'UNIT_LEVEL' : 'HISTORICAL',
      lines: order.items.map(({ id, ...item }) => ({ ...item, orderItemId: id, ...(byLine.get(id) ?? { counts: {}, unitIds: [] }) })),
      shipments: order.shipments.map(row => ({ id: row.id, status: row.status, carrier: row.carrier, trackingNumber: row.trackingNumber,
        shippedAt: row.shippedAt?.toISOString() ?? null, deliveredAt: row.deliveredAt?.toISOString() ?? null,
        unitIds: row.items.flatMap(item => item.fulfillmentUnitId && !item.releasedAt ? [item.fulfillmentUnitId] : []).sort() })),
      paymentAttempts: order.payments.map((row, index) => ({ id: row.id, method: row.paymentMethod, attemptNumber: row.attemptNumber, status: row.status,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        eligibleForResume: index === 0 && row.status === 'PENDING' && !!row.expiresAt && row.expiresAt > now && !!row.sessionId && !!row.actionJson
          && order.status === 'PENDING' && (!order.unpaidExpiresAt || order.unpaidExpiresAt > now) })),
      units, dimensions: {
        payment: { status: order.paymentStatus, deadline: order.unpaidExpiresAt?.toISOString() ?? null, acceptedCaptureId: capture?.id ?? null,
          correctionCaptureIds: order.paymentLedgers.filter(row => row.refundRequired).map(row => row.id).sort() },
        fulfillment: { counts, total: units.length },
        logistics: { shipmentCount: order.shipments.length,
          shippedUnits: order.shipments.filter(row => row.status === 'SHIPPED' || row.status === 'DELIVERED').flatMap(row => row.items).reduce((sum, item) => sum + item.quantity, 0),
          deliveredUnits: order.shipments.filter(row => row.status === 'DELIVERED').flatMap(row => row.items).reduce((sum, item) => sum + item.quantity, 0) },
        refund: { completedMinor: String(refunded), reservedMinor: String(reserved), refundableMinor: String(remaining > 0n ? remaining : 0n),
          ...(terms ? { refundableShippingMinor: balance('', 'SHIPPING', BigInt(terms.shippingNetMinor)),
            refundableShippingTaxMinor: balance('', 'SHIPPING_TAX', BigInt(terms.shippingTaxMinor)) } : {}) },
        promotion: { discountMinor: String(toMinor(order.discountAmount)), statuses: order.promotionRedemptions.map(row => row.status).sort(),
          applications: order.promotionRedemptions.flatMap(row => {
            const provenance = promotionUnitProvenance.safeParse(row.allocation);
            return provenance.success ? [{ ...provenance.data, promotionId: row.promotionId, status: row.status, discountMinor: String(toMinor(row.discountAmount)) }] : [];
          }) },
        commission: { status: order.attribution ? 'EXTENSION_OWNED' : 'NOT_CONFIGURED' },
      },
    };
}
