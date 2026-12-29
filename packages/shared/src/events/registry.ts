import { z } from 'zod';
import { orderCurrency, orderEntityId, orderRefundAllocation, unitFinancialFact, minorUnits } from '../advanced-orders';

const id = z.string().min(1);
const amount = z.number().finite().nonnegative();
const orderNumber = z.string().regex(/^[A-Z]{2,6}-[0-9]{8}-[0-9]{4,}$/).optional();
const json: z.ZodType<unknown> = z.lazy(() => z.union([
  z.string(), z.number().finite(), z.boolean(), z.null(), z.array(json), z.record(json),
]));
const record = z.record(json);
const item = z.object({
  id, productId: id, variantId: id, quantity: z.number().int().positive(),
  unitPrice: amount, fulfillmentData: record.nullable(),
}).strict();
const payment = z.object({
  paymentId: id, orderId: id, userId: id.optional(), amount,
  currency: id, metadata: json,
}).strict();
const customer = z.object({
  id, email: z.string().email(), username: z.string(), locale: z.string().nullable(),
  emailVerified: z.boolean(), createdAt: z.string().datetime(),
}).strict();
const product = z.object({
  id, name: z.string(), isActive: z.boolean(),
  translations: z.array(z.object({
    locale: z.string(), name: z.string(), description: z.string().nullable(),
  }).strict()),
  variants: z.array(z.object({
    id, skuCode: z.string().nullable(), salePrice: amount, stock: z.number().int().nonnegative(),
    isActive: z.boolean(),
  }).strict()),
}).strict();

export const eventRegistry = {
  'customer.created': customer,
  'product.created': product,
  'product.updated': product,
  'order.fulfilled': z.object({
    id, orderNumber, userId: id, status: z.literal('SHIPPED'),
    subtotalAmount: amount, shippingAmount: amount, taxAmount: amount, totalAmount: amount,
    currency: id, items: z.array(item),
    shipment: z.object({
      id, carrier: z.string().nullable(), trackingNumber: z.string().nullable(),
      shippedAt: z.string().datetime().nullable(),
      items: z.array(z.object({ orderItemId: id, quantity: z.number().int().positive() }).strict()),
    }).strict(),
  }).strict(),
  'order.created': z.object({ id, orderNumber, userId: id, totalAmount: amount, currency: id, items: z.array(item) }).strict(),
  'order.confirmed': z.object({
    id, orderId: id, instructions: z.string(),
  }).strict(),
  'order.cancelled': z.object({ id, orderNumber, orderId: id, userId: id, reason: z.string() }).strict(),
  'order.refunded': z.object({
    id, orderNumber, orderId: id, refundId: id, userId: id, paymentId: id.optional(),
    amount, currency: id, fullyRefunded: z.boolean(), reason: z.string().optional(),
    providerRefundId: id.optional(),
    merchandiseAllocation: z.enum(['allocated', 'unallocated']),
    items: z.array(z.object({ orderItemId: id, quantity: z.number().int().positive(), merchandiseAmount: z.string().regex(/^\d+\.\d{2}$/) }).strict()).optional(),
  }).strict(),
  'order.paid': z.object({
    orderId: id, userId: id,
    order: z.object({
      id, orderNumber, userId: id, customerEmail: z.string().nullable(), totalAmount: amount, currency: id,
      attribution: z.object({ installationId: id, pluginSlug: id, reference: id, capturedAt: z.string().datetime() }).strict().nullable(),
      subtotalAmount: z.string().regex(/^\d+\.\d{2}$/),
      shippingAmount: z.string().regex(/^\d+\.\d{2}$/),
      taxAmount: z.string().regex(/^\d+\.\d{2}$/),
      items: z.array(item.extend({
        merchandiseAmount: z.string().regex(/^\d+\.\d{2}$/),
        productName: z.string().optional(), variantName: z.string().optional(),
        skuCode: z.string().nullable().optional(), productTypeData: record,
      }).strict()),
    }).strict(),
    payment: z.object({
      paymentId: id.optional(), paymentMethod: id.optional(),
      paymentIntentId: z.string().nullable().optional(), sessionId: z.string().nullable().optional(),
      providerEventId: z.string().nullable().optional(),
    }).strict(),
    metadata: record,
  }).strict(),
  'payment.succeeded': payment,
  'payment.failed': payment,
  'order.funding_ready': z.object({
    orderId: orderEntityId,
    currency: orderCurrency,
    funding: z.enum(['CAPTURED', 'NOT_REQUIRED']),
    captureId: orderEntityId.nullable(),
    units: z.array(unitFinancialFact),
  }).strict(),
  'order.refund_allocated': z.object({
    orderId: orderEntityId,
    refundId: orderEntityId,
    captureId: orderEntityId,
    currency: orderCurrency,
    allocations: z.array(orderRefundAllocation),
    unallocatedMinor: minorUnits,
  }).strict(),
} as const;

export type EventKey = keyof typeof eventRegistry;
export type EventPayload<K extends EventKey> = z.infer<(typeof eventRegistry)[K]>;
const orderPaid = eventRegistry['order.paid'];
const guestOrderFields = { userId: id.nullable(), buyerKind: z.enum(['ACCOUNT', 'GUEST']).optional() };
const eventRegistryV2 = {
  'order.created': eventRegistry['order.created'].extend(guestOrderFields),
  'order.cancelled': eventRegistry['order.cancelled'].extend(guestOrderFields),
  'order.fulfilled': eventRegistry['order.fulfilled'].extend(guestOrderFields),
  'order.refunded': eventRegistry['order.refunded'].extend(guestOrderFields),
  'order.paid': orderPaid.extend({ ...guestOrderFields, order: orderPaid.shape.order.extend({ userId: id.nullable() }) }),
};
export type EventVersion = 1 | 2;
export type EventPayloadV2Map = { [K in keyof typeof eventRegistryV2]: z.infer<(typeof eventRegistryV2)[K]> };
export type VersionedEventPayload<K extends EventKey, V extends EventVersion> =
  V extends 2 ? K extends keyof EventPayloadV2Map ? EventPayloadV2Map[K] : never : EventPayload<K>;
export type EventSubscription = { type: EventKey; version: EventVersion };
export type PluginEvent<K extends EventKey = EventKey, V extends EventVersion = EventVersion> = {
  id: string; type: K; version: V; aggregateId: string;
  occurredAt: string; attempt: number; data: VersionedEventPayload<K, V>;
};
export type PluginEventHandler = (event: PluginEvent) => unknown | Promise<unknown>;

export function isEventKey(type: unknown): type is EventKey {
  return typeof type === 'string' && Object.prototype.hasOwnProperty.call(eventRegistry, type);
}

export function isEventVersion(type: unknown, version: unknown): version is EventVersion {
  return isEventKey(type) && (version === 1 || version === 2 && Object.prototype.hasOwnProperty.call(eventRegistryV2, type));
}

export function parseEventPayload<K extends EventKey, V extends EventVersion>(type: K, version: V, data: unknown): VersionedEventPayload<K, V>;
export function parseEventPayload<K extends EventKey>(type: K, version: number, data: unknown): VersionedEventPayload<K, EventVersion>;
export function parseEventPayload<K extends EventKey>(type: K, version: number, data: unknown): VersionedEventPayload<K, EventVersion> {
  if (!isEventVersion(type, version)) throw new Error(`Unknown event ${String(type)} v${version}`);
  const parser = version === 1 ? eventRegistry[type] : eventRegistryV2[type as keyof typeof eventRegistryV2];
  const parsed = parser.parse(data);
  // Strip optional undefined properties before writing the immutable JSON snapshot.
  return JSON.parse(JSON.stringify(version === 2 ? { ...parsed,
    buyerKind: 'userId' in parsed && parsed.userId === null ? 'GUEST' : 'ACCOUNT',
  } : parsed)) as VersionedEventPayload<K, EventVersion>;
}
