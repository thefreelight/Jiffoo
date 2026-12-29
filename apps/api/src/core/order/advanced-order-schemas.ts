const text = { type: 'string' };
const flag = { type: 'boolean' };
const count = { type: 'integer', minimum: 0 };
const minor = { type: 'string', pattern: '^(0|[1-9][0-9]*)$' };
const date = { type: 'string', format: 'date-time' };
const nullable = (schema: object) => ({ ...schema, nullable: true });
const enumOf = (...values: string[]) => ({ type: 'string', enum: values });
const arrayOf = (items: object) => ({ type: 'array', items });
const objectOf = (properties: Record<string, object>, optional: string[] = []) => ({
  type: 'object', properties, required: Object.keys(properties).filter(key => !optional.includes(key)), additionalProperties: false,
});
const counts = { type: 'object', additionalProperties: count };
const kind = enumOf('PHYSICAL', 'DIGITAL', 'SERVICE');
const unitStatus = enumOf('WAITING_FUNDS', 'READY', 'IN_PROGRESS', 'UNKNOWN', 'DELIVERED', 'FAILED', 'CANCELLED');
const executionStatus = enumOf('PREPARED', 'SUBMITTED', 'UNKNOWN', 'SUCCEEDED', 'NOT_EXECUTED', 'FAILED_CONFIRMED');
const disposition = enumOf('APPLIED', 'REJECTED', 'CONFLICT', 'STALE');
const promotionStatus = enumOf('RESERVED', 'CONSUMED', 'RELEASED');
const payment = { status: text, deadline: nullable(date) };
const dimensions = {
  fulfillment: objectOf({ counts, total: count }),
  logistics: objectOf({ shipmentCount: count, shippedUnits: count, deliveredUnits: count }),
  refund: objectOf({ completedMinor: minor, reservedMinor: minor, refundableMinor: minor,
    refundableShippingMinor: minor, refundableShippingTaxMinor: minor }, ['refundableShippingMinor', 'refundableShippingTaxMinor']),
};
const common = {
  orderId: text, currency: { type: 'string', pattern: '^[A-Z]{3}$' }, evidence: enumOf('UNIT_LEVEL', 'HISTORICAL'),
  units: arrayOf(objectOf({ unitId: text, orderItemId: text, ordinal: count, kind, status: unitStatus, revision: count,
    grossMinor: minor, discountMinor: minor, merchandiseNetMinor: minor, itemTaxMinor: minor,
    refundableMerchandiseMinor: minor, refundableItemTaxMinor: minor,
    eligibility: objectOf({ start: flag, retry: flag, allocateShipment: flag }),
  })),
  lines: arrayOf(objectOf({ orderItemId: text, productId: text, variantId: text, quantity: count, counts, unitIds: arrayOf(text) })),
  shipments: arrayOf(objectOf({ id: text, status: text, carrier: nullable(text), trackingNumber: nullable(text),
    shippedAt: nullable(date), deliveredAt: nullable(date), unitIds: arrayOf(text) })),
  paymentAttempts: arrayOf(objectOf({ id: text, method: text, attemptNumber: count, status: text, expiresAt: nullable(date), eligibleForResume: flag })),
};

export const customerAdvancedOrderSchema = objectOf({ ...common, dimensions: objectOf({ ...dimensions, payment: objectOf(payment) }) });
export const adminAdvancedOrderSchema = objectOf({ ...common, dimensions: objectOf({ ...dimensions,
  payment: objectOf({ ...payment, acceptedCaptureId: nullable(text), correctionCaptureIds: arrayOf(text) }),
  promotion: objectOf({ discountMinor: minor, statuses: arrayOf(promotionStatus), applications: arrayOf(objectOf({
    promotionId: text, status: promotionStatus, discountMinor: minor,
    source: objectOf({ scope: enumOf('ORDER', 'ORDER_ITEM', 'FULFILLMENT_UNIT'), ownerKey: text, campaignRef: text,
      promotionVersion: minor, eligibilityRevision: text }),
    selectedUnits: arrayOf(objectOf({ unitId: text, orderItemId: text, amountMinor: minor })),
  })) }, ['applications']),
  commission: objectOf({ status: enumOf('EXTENSION_OWNED', 'NOT_CONFIGURED') }),
}) });

export const unitExecutionHistorySchema = objectOf({ unitId: text, executions: arrayOf(objectOf({
  id: text, sequence: count, status: executionStatus, owner: enumOf('PROVIDER', 'SHIPMENT', 'MANUAL'), createdAt: date, finalizedAt: nullable(date),
  observations: arrayOf(objectOf({ id: text, disposition, outcome: nullable(executionStatus), receivedAt: date, observedAt: nullable(date), sourceRevision: nullable(minor) })),
})) });

export const unitExecutionSchema = objectOf({ id: text, status: executionStatus, requestKey: text, sequence: count }, ['requestKey', 'sequence']);
export const unitObservationSchema = objectOf({ id: text, disposition, outcome: nullable(executionStatus) });
export const shipmentActionSchema = objectOf({ id: text, status: text, carrier: nullable(text), trackingNumber: nullable(text),
  shippedAt: nullable(date), deliveredAt: nullable(date) });
