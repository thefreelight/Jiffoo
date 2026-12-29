import { z } from 'zod';

export const orderEntityId = z.string().min(1).max(255);
export const minorUnits = z.string().regex(/^(0|[1-9][0-9]*)$/);
export const orderCurrency = z.string().regex(/^[A-Z]{3}$/);
export const fulfillmentUnitKind = z.enum(['PHYSICAL', 'DIGITAL', 'SERVICE']);
export const fulfillmentUnitStatus = z.enum(['WAITING_FUNDS', 'READY', 'IN_PROGRESS', 'UNKNOWN', 'DELIVERED', 'FAILED', 'CANCELLED']);
export const executionOutcome = z.enum(['SUBMITTED', 'UNKNOWN', 'SUCCEEDED', 'NOT_EXECUTED', 'FAILED_CONFIRMED']);
export const promotionApplicationScope = z.enum(['ORDER', 'ORDER_ITEM', 'FULFILLMENT_UNIT']);

export const unitMoney = z.object({
  grossMinor: minorUnits,
  discountMinor: minorUnits,
  merchandiseNetMinor: minorUnits,
  itemTaxMinor: minorUnits,
}).strict();

export const unitFinancialFact = unitMoney.extend({
  unitId: orderEntityId,
  orderItemId: orderEntityId,
  ordinal: z.number().int().positive(),
});

export const fulfillmentUnitProjection = unitFinancialFact.extend({
  kind: fulfillmentUnitKind,
  status: fulfillmentUnitStatus,
  revision: z.number().int().nonnegative(),
  refundableMerchandiseMinor: minorUnits,
  refundableItemTaxMinor: minorUnits,
  eligibility: z.object({ start: z.boolean(), retry: z.boolean(), allocateShipment: z.boolean() }).strict(),
});

const componentAmount = z.object({ amountMinor: minorUnits });
export const orderRefundAllocation = z.discriminatedUnion('kind', [
  componentAmount.extend({ kind: z.literal('ITEM_MERCHANDISE'), unitId: orderEntityId, orderItemId: orderEntityId }).strict(),
  componentAmount.extend({ kind: z.literal('ITEM_TAX'), unitId: orderEntityId, orderItemId: orderEntityId }).strict(),
  componentAmount.extend({ kind: z.literal('SHIPPING') }).strict(),
  componentAmount.extend({ kind: z.literal('SHIPPING_TAX') }).strict(),
]);

export const orderRefundCommand = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('PARTIAL'), captureId: orderEntityId, allocations: z.array(orderRefundAllocation).min(1), reason: z.string().max(500).optional() }).strict(),
  z.object({ mode: z.literal('FULL'), captureId: orderEntityId, reason: z.string().max(500).optional() }).strict(),
]);

export const shipmentAllocationCommand = z.object({
  unitIds: z.array(orderEntityId).min(1),
}).strict().refine(value => new Set(value.unitIds).size === value.unitIds.length);

export const shipmentDispatchCommand = z.object({
  carrier: z.string().trim().min(1).max(128),
  trackingNumber: z.string().trim().min(1).max(255),
}).strict();

export const fulfillmentObservationEvidence = z.object({
  sourceEventKey: orderEntityId,
  sourceRevision: minorUnits.optional(),
  observedAt: z.string().datetime().optional(),
  outcome: executionOutcome,
  evidence: z.record(z.unknown()),
}).strict();

const executionStatus = z.enum(['PREPARED', 'SUBMITTED', 'UNKNOWN', 'SUCCEEDED', 'NOT_EXECUTED', 'FAILED_CONFIRMED']);
export const unitExecutionHistory = z.object({
  unitId: orderEntityId,
  executions: z.array(z.object({
    id: orderEntityId, sequence: z.number().int().positive(), status: executionStatus,
    owner: z.enum(['PROVIDER', 'SHIPMENT', 'MANUAL']), createdAt: z.string().datetime(), finalizedAt: z.string().datetime().nullable(),
    observations: z.array(z.object({ id: orderEntityId, disposition: z.enum(['APPLIED', 'REJECTED', 'CONFLICT', 'STALE']),
      outcome: executionStatus.nullable(), receivedAt: z.string().datetime(), observedAt: z.string().datetime().nullable(),
      sourceRevision: minorUnits.nullable(),
    }).strict()),
  }).strict()),
}).strict();

const unitCounts = z.record(fulfillmentUnitStatus, z.number().int().nonnegative());
export const promotionUnitProvenance = z.object({
  source: z.object({ scope: promotionApplicationScope, ownerKey: z.string(), campaignRef: z.string(), promotionVersion: minorUnits,
    eligibilityRevision: z.string() }).strip(),
  selectedUnits: z.array(z.object({ unitId: orderEntityId, orderItemId: orderEntityId, amountMinor: minorUnits }).strip()),
}).strip();

export const promotionApplicationProjection = promotionUnitProvenance.extend({
  promotionId: orderEntityId, status: z.enum(['RESERVED', 'CONSUMED', 'RELEASED']), discountMinor: minorUnits,
});

export const advancedOrderProjection = z.object({
  orderId: orderEntityId,
  currency: orderCurrency,
  evidence: z.enum(['UNIT_LEVEL', 'HISTORICAL']),
  dimensions: z.object({
    payment: z.object({ status: z.string(), deadline: z.string().datetime().nullable(), acceptedCaptureId: orderEntityId.nullable(), correctionCaptureIds: z.array(orderEntityId) }).strict(),
    fulfillment: z.object({ counts: unitCounts, total: z.number().int().nonnegative() }).strict(),
    logistics: z.object({ shipmentCount: z.number().int().nonnegative(), shippedUnits: z.number().int().nonnegative(), deliveredUnits: z.number().int().nonnegative() }).strict(),
    refund: z.object({ completedMinor: minorUnits, reservedMinor: minorUnits, refundableMinor: minorUnits,
      refundableShippingMinor: minorUnits.optional(), refundableShippingTaxMinor: minorUnits.optional() }).strict(),
    promotion: z.object({ discountMinor: minorUnits, statuses: z.array(z.enum(['RESERVED', 'CONSUMED', 'RELEASED'])),
      applications: z.array(promotionApplicationProjection).optional() }).strict(),
    commission: z.object({ status: z.enum(['EXTENSION_OWNED', 'NOT_CONFIGURED']) }).strict(),
  }).strict(),
  units: z.array(fulfillmentUnitProjection),
  lines: z.array(z.object({ orderItemId: orderEntityId, productId: orderEntityId, variantId: orderEntityId,
    quantity: z.number().int().positive(), counts: unitCounts, unitIds: z.array(orderEntityId) }).strict()),
  shipments: z.array(z.object({ id: orderEntityId, status: z.string(), carrier: z.string().nullable(), trackingNumber: z.string().nullable(),
    shippedAt: z.string().datetime().nullable(), deliveredAt: z.string().datetime().nullable(), unitIds: z.array(orderEntityId) }).strict()),
  paymentAttempts: z.array(z.object({ id: orderEntityId, method: z.string(), attemptNumber: z.number().int().positive(), status: z.string(),
    expiresAt: z.string().datetime().nullable(), eligibleForResume: z.boolean() }).strict()),
}).strict();

export type AdvancedOrderProjection = z.infer<typeof advancedOrderProjection>;
export const customerAdvancedOrderProjection = advancedOrderProjection.extend({ dimensions: advancedOrderProjection.shape.dimensions
  .pick({ payment: true, fulfillment: true, logistics: true, refund: true })
  .extend({ payment: advancedOrderProjection.shape.dimensions.shape.payment.pick({ status: true, deadline: true }) }),
});
export type CustomerAdvancedOrderProjection = z.infer<typeof customerAdvancedOrderProjection>;

export const orderPaymentChannels = z.object({
  orderId: orderEntityId, currency: orderCurrency, deadline: z.string().datetime().nullable(),
  channels: z.array(z.object({ pluginSlug: orderEntityId, displayName: z.string(), eligible: z.boolean(), reason: z.string().nullable() }).strict()),
  latestAttempt: z.object({ paymentId: orderEntityId, pluginSlug: orderEntityId, attemptNumber: z.number().int().positive(),
    status: z.enum(['CREATING', 'PENDING', 'UNKNOWN', 'REQUIRES_REVIEW', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED']),
    expiresAt: z.string().datetime().nullable(), sessionStatus: z.enum(['NONE', 'AVAILABLE', 'EXPIRED', 'UNAVAILABLE']),
  }).strict().nullable(),
  recovery: z.object({ status: z.enum(['AVAILABLE', 'QUERY_REQUIRED', 'BLOCKED']), reason: z.string().nullable() }).strict(),
}).strict();
export type OrderPaymentChannels = z.infer<typeof orderPaymentChannels>;
export type OrderRefundCommand = z.infer<typeof orderRefundCommand>;
export type FulfillmentObservationEvidence = z.infer<typeof fulfillmentObservationEvidence>;
