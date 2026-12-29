import { z } from 'zod';
import type { EventPayload } from '@jiffoo/shared';
import {
  OrderItemFulfillmentStatus as PrismaOrderItemFulfillmentStatus,
  OrderPaymentStatus as PrismaOrderPaymentStatus,
  OrderStatus as PrismaOrderStatus,
  ShipmentStatus as PrismaShipmentStatus,
} from '@prisma/client';

// Order Item
export const OrderItemSchema = z.object({
  productId: z.string().min(1, 'Product ID is required'),
  variantId: z.string().min(1, 'Variant ID is required'),
  quantity: z.number().int().positive('Quantity must be positive'),
  fulfillmentData: z.record(z.unknown()).optional(),
});

export const DEFAULT_COUNTRIES_REQUIRE_STATE_POSTAL = ['US', 'CA', 'AU', 'CN', 'GB'] as const;

export function normalizeCountryCode(country: string): string {
  const value = country.trim().toUpperCase();
  if (value === 'UK') return 'GB';
  return value;
}

export function countryRequiresStatePostal(
  country: string,
  countriesRequireStatePostal: readonly string[] = DEFAULT_COUNTRIES_REQUIRE_STATE_POSTAL
): boolean {
  const code = normalizeCountryCode(country);
  return countriesRequireStatePostal.includes(code);
}

// Shipping Address
export const ShippingAddressSchema = z.object({
  firstName: z.string().trim().min(1, 'First name is required'),
  lastName: z.string().trim().min(1, 'Last name is required'),
  phone: z.string().trim().min(1, 'Phone number is required'),
  addressLine1: z.string().trim().min(1, 'Address line 1 is required'),
  addressLine2: z.string().trim().optional(),
  city: z.string().trim().min(1, 'City is required'),
  state: z.string().trim().optional(),
  postalCode: z.string().trim().optional(),
  country: z.string().trim().min(1, 'Country is required'),
  email: z.string().trim().email('Valid email is required').optional(),
});

// Create Order Request
export const CreateOrderSchema = z.object({
  items: z.array(OrderItemSchema).min(1, 'Order must have at least one item'),
  shippingAddress: ShippingAddressSchema.optional(),
  taxAddress: z.object({ country: z.string().trim().regex(/^[A-Za-z]{2}$/).transform(value => value.toUpperCase()), state: z.string().trim().optional(), city: z.string().trim().optional(), postalCode: z.string().trim().optional(), addressLine1: z.string().trim().optional(), addressLine2: z.string().trim().optional() }).optional(),
  customerEmail: z.string().email('Valid email is required').optional(),
  currency: z.string().optional(),
  paymentTermId: z.string().optional(), // B2B payment terms
  shippingOptionId: z.string().min(1),
  paymentMethod: z.string().min(1),
  expectedTotal: z.string().regex(/^\d+(?:\.\d+)?$/),
  idempotencyKey: z.string().trim().min(1).max(200),
  pluginPurchaseOriginId: z.string().uuid().optional(),
  attributionToken: z.string().max(4096).optional(),
});

// Order Status Enum, derived from the Prisma `OrderStatus` enum.
export const OrderStatus = PrismaOrderStatus;

export type OrderStatusType = typeof OrderStatus[keyof typeof OrderStatus];

// Payment Status Enum, derived from the Prisma `OrderPaymentStatus` enum.
export const PaymentStatus = PrismaOrderPaymentStatus;

export type PaymentStatusType = typeof PaymentStatus[keyof typeof PaymentStatus];

// Item fulfillment status, derived from the Prisma `OrderItemFulfillmentStatus` enum.
export const OrderItemFulfillmentStatus = PrismaOrderItemFulfillmentStatus;

export type OrderItemFulfillmentStatusType =
  typeof OrderItemFulfillmentStatus[keyof typeof OrderItemFulfillmentStatus];

// Shipment status, derived from the Prisma `ShipmentStatus` enum.
export const ShipmentStatus = PrismaShipmentStatus;

export type ShipmentStatusType = typeof ShipmentStatus[keyof typeof ShipmentStatus];

// TypeScript Type Inferenece
export type OrderItemRequest = z.infer<typeof OrderItemSchema>;
export type ShippingAddressRequest = z.infer<typeof ShippingAddressSchema>;
export type CreateOrderRequest = z.infer<typeof CreateOrderSchema>;

/** Result of an order creation attempt. A replay returns the original order. */
export type OrderCreationResult = { order: OrderResponse; replayed: boolean };

/**
 * Read projection of an order. Other modules consume the order through this
 * projection instead of reading the order table themselves.
 */
export interface OrderProjectionItem {
  id: string;
  productId: string;
  variantId: string;
  quantity: number;
  unitPrice: number;
  fulfillmentData: unknown;
  catalogSnapshot: unknown;
}

export interface OrderProjection {
  id: string;
  orderNumber: string;
  checkoutQuoteId: string | null;
  userId: string | null;
  customerEmail: string | null;
  status: OrderStatusType;
  paymentStatus: PaymentStatusType;
  totalAmount: number;
  currency: string;
  subtotalAmount: number;
  shippingAmount: number;
  taxAmount: number;
  items: OrderProjectionItem[];
}

/** The order body of the order.paid event payload. */
/**
 * The published line item of a paid order.
 *
 * The shape is the one the `order.paid` event publishes, so the event item and
 * the item of a paid-order read are the same value.
 */
export type OrderPaidPayloadItem = EventPayload<'order.paid'>['order']['items'][number];

export interface OrderPaidPayload {
  attribution: { installationId: string; pluginSlug: string; reference: string; capturedAt: string } | null;
  subtotalAmount: string;
  shippingAmount: string;
  taxAmount: string;
  id: string;
  orderNumber: string;
  userId: string | null;
  customerEmail: string | null;
  totalAmount: number;
  currency: string;
  items: OrderPaidPayloadItem[];
}


// Shipping Address Response
export interface ShippingAddressResponse {
  id: string;
  firstName: string;
  lastName: string;
  phone: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  email?: string;
}

// Shipment Response
export interface ShipmentResponse {
  id: string;
  trackingNumber?: string | null;
  carrier?: string | null;
  status: ShipmentStatusType;
  trackingUrl?: string | null;
  estimatedDeliveryAt?: string | null;
  lastCheckedAt?: string | null;
  events?: Array<Record<string, unknown>>;
  items: Array<{ id: string; orderItemId: string; quantity: number }>;
}

// Order Response Interface
export interface OrderResponse {
  pluginReturnTarget?: { path: string; title: { en: string; 'zh-Hans': string; 'zh-Hant': string } };
  orderNumber: string;
  id: string;
  userId: string | null;
  status: OrderStatusType;
  paymentStatus: PaymentStatusType;
  subtotalAmount?: number;
  shippingAmount: number;
  shippingMethod: { providerSlug: string; optionId: string; label: string; amountMinor: number } | null;
  taxAmount: number;
  taxInclusive: boolean;
  totalAmount: number;
  paymentMethod: string | null;
  paymentInstructions?: string | null;
  paymentSessionId?: string | null;
  paymentId?: string | null;
  paymentAttemptState?: string | null;
  refundRequired?: boolean;
  refunds?: Array<{ status: 'completed' | 'pending'; amount: string; currency: string; occurredAt: string }>;
  unpaidExpiresAt: string | null;
  currency: string;
  shippingAddress: ShippingAddressResponse | null;
  items: OrderItemResponse[];
  shipments?: ShipmentResponse[];
  createdAt: string;
  updatedAt: string;
  cancelReason?: string | null;
  cancelledAt?: string | null;
  paymentTermId?: string | null; // B2B payment term
  paymentDueDate?: string | null; // B2B payment due date
}

// Order Item Response Interface
export interface OrderItemResponse {
  id: string;
  productId: string;
  productName: string;
  productImages: string[];
  variantId: string;
  variantName?: string;
  variantAttributes?: Record<string, unknown> | null;
  quantity: number;
  unitPrice: number;
  taxAmount: number;
  totalPrice: number;
  /**
   * Fulfillment status for this order item.
   * Stored in DB as OrderItem.fulfillmentStatus.
   */
  fulfillmentStatus?: OrderItemFulfillmentStatusType;
  /**
   * Fulfillment data for this order item (e.g., digital delivery payload).
   * Stored in DB as JSON (OrderItem.fulfillmentData).
   */
  fulfillmentData?: Record<string, unknown> | null;
  currency: string;
}

// Paginated Order List Response (PageResult format)
export interface OrderListResponse {
  items: OrderResponse[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}
