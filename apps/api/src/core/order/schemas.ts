/**
 * Order Module OpenAPI Schemas
 *
 * Detailed schema definitions for all order endpoints
 */

import {
  createTypedCrudResponses,
  createTypedCreateResponses,
  createTypedReadResponses,
  createTypedUpdateResponses,
  createPageResultSchema,
  createSuccessResponseSchema,
  errorResponseSchema,
} from '@/types/common-dto';
import {
  orderItemFulfillmentStatusValues,
  orderStatusValues,
  paymentStatusValues,
  shipmentStatusValues,
} from './policy';

const orderStatusEnum = [...orderStatusValues()];

const paymentStatusEnum = [...paymentStatusValues()];

const fulfillmentStatusEnum = [...orderItemFulfillmentStatusValues()];

const shipmentStatusEnum = [...shipmentStatusValues()];

// ============================================================================
// Order Item Response Schema
// ============================================================================

const orderItemResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Order item ID' },
    productId: { type: 'string', description: 'Product ID' },
    productName: { type: 'string', description: 'Product name snapshot' },
    productImages: { type: 'array', items: { type: 'string' }, description: 'Product image snapshots' },
    variantId: { type: 'string', description: 'Product variant ID' },
    variantName: { type: 'string', nullable: true, description: 'Variant name snapshot' },
    variantAttributes: { type: 'object', nullable: true, additionalProperties: true, description: 'Variant attributes snapshot' },
    quantity: { type: 'number', description: 'Quantity ordered' },
    unitPrice: { type: 'number', description: 'Unit price at time of order' },
    taxAmount: { type: 'number', description: 'Tax recorded for this item' },
    totalPrice: { type: 'number', description: 'Total price for this item' },
    fulfillmentStatus: {
      type: 'string',
      enum: fulfillmentStatusEnum,
      nullable: true,
      description: 'Fulfillment status',
    },
    fulfillmentData: { type: 'object', nullable: true, additionalProperties: true, description: 'Fulfillment payload' },
  },
  required: ['id', 'productId', 'productName', 'variantId', 'quantity', 'unitPrice', 'totalPrice'],
} as const;

const shipmentItemResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Shipment item ID' },
    orderItemId: { type: 'string', description: 'Associated order item ID' },
    quantity: { type: 'number', description: 'Quantity shipped' },
  },
  required: ['id', 'orderItemId', 'quantity'],
} as const;

const shipmentResponseSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', description: 'Shipment ID' },
    trackingNumber: { type: 'string', nullable: true, description: 'Carrier tracking number' },
    carrier: { type: 'string', nullable: true, description: 'Shipping carrier' },
    status: { type: 'string', enum: shipmentStatusEnum, description: 'Shipment status' },
    shippedAt: { type: 'string', format: 'date-time', nullable: true, description: 'Shipment time' },
    deliveredAt: { type: 'string', format: 'date-time', nullable: true, description: 'Delivery time' },
    items: { type: 'array', items: shipmentItemResponseSchema, description: 'Shipment items' },
  },
  required: ['id', 'status', 'items'],
} as const;

// ============================================================================
// Order Response Schema
// ============================================================================

const orderResponseSchema = {
  type: 'object',
  properties: {
    pluginReturnTarget: { type: 'object', additionalProperties: false, required: ['path', 'title'], properties: {
      path: { type: 'string' }, title: { type: 'object', additionalProperties: false, required: ['en', 'zh-Hans', 'zh-Hant'],
        properties: { en: { type: 'string' }, 'zh-Hans': { type: 'string' }, 'zh-Hant': { type: 'string' } } } } },
    orderNumber: { type: 'string', pattern: '^[A-Z]{2,6}-[0-9]{8}-[0-9]{4,}$' },
    id: { type: 'string', description: 'Order ID' },
    userId: { type: 'string', description: 'User ID who placed the order' },
    status: { type: 'string', enum: orderStatusEnum, description: 'Order status' },
    paymentStatus: { type: 'string', enum: paymentStatusEnum, description: 'Payment status' },
    subtotalAmount: { type: 'number', description: 'Subtotal before tax/shipping' },
    shippingAmount: { type: 'number', description: 'Shipping amount' },
    shippingMethod: {
      type: 'object', nullable: true,
      properties: {
        providerSlug: { type: 'string' }, optionId: { type: 'string' },
        label: { type: 'string' }, amountMinor: { type: 'integer' },
      },
      required: ['providerSlug', 'optionId', 'label', 'amountMinor'],
    },
    taxAmount: { type: 'number', description: 'Total tax recorded' },
    taxInclusive: { type: 'boolean', description: 'Whether prices include tax' },
    totalAmount: { type: 'number', description: 'Total order amount' },
    paymentMethod: { type: 'string', nullable: true },
    paymentInstructions: { type: 'string', nullable: true },
    paymentSessionId: { type: 'string', nullable: true },
    paymentId: { type: 'string', nullable: true },
    paymentAttemptState: { type: 'string', nullable: true },
    refundRequired: { type: 'boolean' },
    unpaidExpiresAt: { type: 'string', format: 'date-time', nullable: true },
    currency: { type: 'string', description: 'Currency code (e.g., USD)' },
    shippingAddress: { type: 'object', nullable: true, additionalProperties: true, description: 'Shipping address snapshot' },
    shipments: { type: 'array', items: shipmentResponseSchema, description: 'Shipment records (if any)' },
    items: { type: 'array', items: orderItemResponseSchema, description: 'Order items' },
    createdAt: { type: 'string', format: 'date-time', description: 'Order creation timestamp' },
    updatedAt: { type: 'string', format: 'date-time', description: 'Last update timestamp' },
    cancelReason: { type: 'string', nullable: true, description: 'Cancellation reason (if cancelled)' },
    cancelledAt: { type: 'string', format: 'date-time', nullable: true, description: 'Cancellation time (if cancelled)' },
  },
  required: ['id', 'orderNumber', 'userId', 'status', 'paymentStatus', 'totalAmount', 'currency', 'items', 'createdAt', 'updatedAt'],
} as const;

// ============================================================================
// Endpoint Schemas
// ============================================================================

export const orderSchemas = {
  trackingClaim: {
    params: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string', minLength: 1 } },
    },
    response: {
      ...createTypedUpdateResponses({
        type: 'object',
        additionalProperties: false,
        required: ['claimed'],
        properties: { claimed: { type: 'boolean' } },
      }),
      409: errorResponseSchema,
    },
  },
  // POST /api/orders/
  createOrder: {
    body: {
      type: 'object',
      required: ['items', 'shippingOptionId', 'paymentMethod', 'expectedTotal', 'idempotencyKey'],
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            required: ['productId', 'variantId', 'quantity'],
            properties: {
              productId: { type: 'string', description: 'Product ID to order' },
              variantId: { type: 'string', description: 'Product variant ID' },
              quantity: { type: 'integer', minimum: 1, description: 'Quantity to order' },
            },
          },
          description: 'List of items to order',
        },
        shippingAddress: {
          type: 'object',
          nullable: true,
          additionalProperties: true,
          required: ['addressLine1', 'city', 'country'],
          properties: {
            firstName: { type: 'string', minLength: 1, description: 'Recipient first name' },
            lastName: { type: 'string', minLength: 1, description: 'Recipient last name' },
            fullName: { type: 'string', minLength: 1, description: 'Legacy full name field' },
            phone: { type: 'string', minLength: 1, description: 'Recipient phone number (optional for legacy payloads)' },
            addressLine1: { type: 'string', minLength: 1, description: 'Street address line 1' },
            addressLine2: { type: 'string', nullable: true, description: 'Street address line 2 (optional)' },
            city: { type: 'string', minLength: 1, description: 'City' },
            state: { type: 'string', nullable: true, description: 'State / Province / Region (required for some countries)' },
            postalCode: { type: 'string', nullable: true, description: 'Postal / ZIP code (required for some countries)' },
            country: { type: 'string', minLength: 1, description: 'Country / Region' },
            email: { type: 'string', format: 'email', nullable: true, description: 'Address contact email (optional)' },
          },
          description: 'Shipping address for the order',
        },
        taxAddress: { type: 'object', required: ['country'], additionalProperties: false, properties: { country: { type: 'string', pattern: '^[A-Za-z]{2}$' }, state: { type: 'string' }, city: { type: 'string' }, postalCode: { type: 'string' }, addressLine1: { type: 'string' }, addressLine2: { type: 'string' } } },
        customerEmail: {
          type: 'string',
          format: 'email',
          description: 'Customer contact email (optional, defaults to authenticated user email)',
        },
        pluginPurchaseOriginId: { type: 'string', format: 'uuid' },
        attributionToken: { type: 'string', maxLength: 4096 },
        shippingOptionId: { type: 'string', minLength: 1, description: 'Selected shipping option ID' },
        paymentMethod: { type: 'string', minLength: 1, description: 'Selected payment provider slug' },
        expectedTotal: { type: 'string', pattern: '^\\d+(?:\\.\\d+)?$', description: 'Confirmed quote total' },
        currency: { type: 'string', description: 'Optional assertion of the currency of the store; a currency that differs from the store is refused' },
        idempotencyKey: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          pattern: '^.*\\S.*$',
          description: 'Client generated key that makes a repeated request return the original order',
        },
      },
    },
    response: {
      ...createTypedCreateResponses(orderResponseSchema),
      200: createSuccessResponseSchema(orderResponseSchema),
      500: { ...errorResponseSchema, description: 'Includes PLUGIN_PACKAGE_CORRUPT' },
      503: { ...errorResponseSchema, description: 'PLUGIN_PACKAGE_UNAVAILABLE or PLUGIN_PACKAGE_MATERIALIZATION_TIMEOUT' },
    },
  },

  // GET /api/orders/ (paginated)
  listOrders: {
    querystring: {
      type: 'object',
      properties: {
        page: { type: 'integer', default: 1, minimum: 1, description: 'Page number' },
        limit: { type: 'integer', default: 10, minimum: 1, maximum: 100, description: 'Items per page' },
        status: { type: 'string', enum: orderStatusEnum, description: 'Filter by order status' },
      },
    },
    response: createTypedReadResponses(createPageResultSchema(orderResponseSchema)),
  },

  // GET /api/orders/:id
  getOrder: {
    params: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Internal order ID or readable order number' },
      },
    },
    response: createTypedReadResponses(orderResponseSchema),
  },

  // POST /api/orders/:id/cancel
  cancelOrder: {
    params: {
      type: 'object',
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Order ID to cancel' },
      },
    },
    body: {
      type: 'object',
      required: ['cancelReason'],
      properties: {
        cancelReason: { type: 'string', minLength: 1, description: 'Reason for cancellation' },
      },
    },
    response: { ...createTypedUpdateResponses(orderResponseSchema), 409: errorResponseSchema },
  },
} as const;
