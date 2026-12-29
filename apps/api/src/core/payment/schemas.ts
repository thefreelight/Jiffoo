/**
 * Payment Module OpenAPI Schemas
 *
 * Detailed schema definitions for all payment endpoints
 */

import {
  createTypedCrudResponses,
  createTypedReadResponses,
  errorResponseSchema,
} from '@/types/common-dto';

const channelString = { type: 'string' };
const nullableChannelString = { type: 'string', nullable: true };
const nullableChannelDate = { type: 'string', format: 'date-time', nullable: true };
const channelObject = (properties: Record<string, object>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export const orderPaymentChannelsResponses = createTypedReadResponses(channelObject({
  orderId: channelString, currency: channelString, deadline: nullableChannelDate,
  channels: { type: 'array', items: channelObject({ pluginSlug: channelString, displayName: channelString,
    eligible: { type: 'boolean' }, reason: { ...nullableChannelString, description: 'Machine-readable payment rejection code; null when a new attempt may be requested.' } }) },
  latestAttempt: { ...channelObject({ paymentId: channelString, pluginSlug: channelString, attemptNumber: { type: 'integer', minimum: 1 },
    status: { type: 'string', enum: ['CREATING', 'PENDING', 'UNKNOWN', 'REQUIRES_REVIEW', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED'] },
    expiresAt: nullableChannelDate, sessionStatus: { type: 'string', enum: ['NONE', 'AVAILABLE', 'EXPIRED', 'UNAVAILABLE'] },
  }), nullable: true },
  recovery: channelObject({ status: { type: 'string', enum: ['AVAILABLE', 'QUERY_REQUIRED', 'BLOCKED'] }, reason: nullableChannelString }),
}));

// ============================================================================
// Payment Method Schema
// ============================================================================

const paymentMethodSchema = {
  type: 'object',
  properties: {
    pluginSlug: { type: 'string', description: 'Plugin slug identifier' },
    name: { type: 'string', description: 'Payment method name (lowercase)' },
    displayName: { type: 'string', description: 'Display name for UI' },
    icon: { type: 'string', description: 'Icon URL path' },
    supportedCurrencies: {
      type: 'array',
      items: { type: 'string' },
      description: 'List of supported currency codes',
    },
    isLive: { type: 'boolean', description: 'Whether this is a live (real) payment method' },
  },
  required: ['pluginSlug', 'name', 'displayName', 'icon', 'supportedCurrencies', 'isLive'],
} as const;

// ============================================================================
// Payment Session Schema
// ============================================================================

const paymentSessionSchema = {
  type: 'object',
  properties: {
    paymentId: { type: 'string' },
    sessionId: { type: 'string', description: 'Payment session ID' },
    url: { type: 'string', description: 'Redirect URL for payment' },
    action: {
      oneOf: [
        { type: 'object', properties: { type: { type: 'string', const: 'redirect' }, url: { type: 'string', format: 'uri' } }, required: ['type', 'url'], additionalProperties: false },
        { type: 'object', properties: { type: { type: 'string', const: 'instructions' }, text: { type: 'string', minLength: 1 } }, required: ['type', 'text'], additionalProperties: false },
      ],
    },
    expiresAt: { type: 'string', format: 'date-time', description: 'Session expiration time' },
  },
  required: ['sessionId', 'action', 'expiresAt'],
} as const;

// ============================================================================
// Payment Verification Schema
// ============================================================================

const paymentVerificationSchema = {
  type: 'object',
  properties: {
    paymentId: { type: 'string', description: 'Core payment ID' },
    sessionId: { type: 'string', nullable: true, description: 'PSP session ID' },
    orderId: { type: 'string', nullable: true, description: 'Associated order ID' },
    orderNumber: { type: 'string' },
    status: { type: 'string', description: 'Payment status (completed, pending, failed)' },
    paidAt: { type: 'string', format: 'date-time', nullable: true, description: 'Payment completion time' },
    paymentMethod: { type: 'string', description: 'Payment method used' },
  },
  required: ['paymentId', 'sessionId', 'orderNumber', 'status', 'paymentMethod'],
} as const;

// ============================================================================
// Webhook Response Schema
// ============================================================================

const webhookResponseSchema = {
  type: 'object',
  properties: {
    received: { type: 'boolean', description: 'Whether the webhook was received successfully' },
  },
  required: ['received'],
} as const;

// ============================================================================
// Endpoint Schemas
// ============================================================================

export const paymentSchemas = {
  // GET /api/payments/available-methods
  getAvailableMethods: {
    response: createTypedReadResponses({
      type: 'array',
      items: paymentMethodSchema,
      description: 'List of available payment methods',
    }),
  },

  // POST /api/payments/create-session
  createSession: {
    body: {
      type: 'object',
      required: ['paymentMethod', 'orderId'],
      properties: {
        paymentMethod: { type: 'string', description: 'Payment method to use' },
        orderId: { type: 'string', description: 'Order ID to pay for' },
        successUrl: { type: 'string', format: 'uri', description: 'Storefront-origin URL to redirect on successful payment' },
        cancelUrl: { type: 'string', format: 'uri', description: 'Storefront-origin URL to redirect on cancelled payment' },
        idempotencyKey: { type: 'string', description: 'Idempotency key to avoid duplicate payment sessions' },
      },
    },
    response: {
      ...createTypedCrudResponses(paymentSessionSchema),
      409: errorResponseSchema,
      500: { ...errorResponseSchema, description: 'Includes PLUGIN_PACKAGE_CORRUPT' },
      503: { ...errorResponseSchema, description: 'PLUGIN_PACKAGE_UNAVAILABLE or PLUGIN_PACKAGE_MATERIALIZATION_TIMEOUT' },
    },
  },

  // GET /api/payments/verify/:paymentId
  verifyPayment: {
    params: {
      type: 'object',
      required: ['paymentId'],
      properties: {
        paymentId: { type: 'string', description: 'Core payment ID to verify' },
      },
    },
    response: createTypedReadResponses(paymentVerificationSchema),
  },

  // POST /api/payments/webhook/:provider
  webhook: {
    params: {
      type: 'object',
      required: ['provider'],
      properties: {
        provider: { type: 'string', description: 'Payment provider name' },
      },
    },
    response: {
      ...createTypedCrudResponses(webhookResponseSchema),
      413: errorResponseSchema,
      415: errorResponseSchema,
      500: { ...errorResponseSchema, description: 'Includes PLUGIN_PACKAGE_CORRUPT' },
      503: { ...errorResponseSchema, description: 'PLUGIN_PACKAGE_UNAVAILABLE or PLUGIN_PACKAGE_MATERIALIZATION_TIMEOUT' },
    },
  },
} as const;
