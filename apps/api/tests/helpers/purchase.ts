import type { FastifyInstance } from 'fastify';
import { vi } from 'vitest';
import { systemSettingsService } from '@/core/settings/service';

export async function withCheckoutDeadline<T>(minutes: number, run: () => Promise<T>): Promise<T> {
  const read = systemSettingsService.getSetting.bind(systemSettingsService);
  const spy = vi.spyOn(systemSettingsService, 'getSetting').mockImplementation(key =>
    key === 'checkout.paymentDeadlineMinutes' ? Promise.resolve(minutes) : read(key));
  try { return await run(); } finally { spy.mockRestore(); }
}

export async function dispatchPhysicalOrder(app: FastifyInstance, headers: Record<string, string>, orderId: string,
  unitIds: string[], carrier: string, trackingNumber: string) {
  const path = `/api/v1/admin/orders/${orderId}/shipments`;
  const allocated = await app.inject({ method: 'POST', url: path, headers: { ...headers, 'idempotency-key': `fixture-shipment:${orderId}` }, payload: { unitIds } });
  if (allocated.statusCode !== 200) throw new Error(allocated.body);
  return app.inject({ method: 'POST', url: `${path}/${allocated.json().data.id}/dispatch`, headers, payload: { carrier, trackingNumber } });
}

export type PurchaseHeaders = Record<string, string>;
type Caller = string | PurchaseHeaders;
type LoosePayload = Record<string, any>;
type Confirmation = { quoteId: string; confirmationDigest: string };
const headersFor = (caller: Caller): PurchaseHeaders => typeof caller === 'string'
  ? { authorization: `Bearer ${caller}` } : caller;

/** Move a test fixture's old item fields into the real Phase 4 quotation request. */
export function quoteInputFromItems(payload: LoosePayload): LoosePayload {
  const { items, shippingAddress, taxAddress, shippingOptionId, paymentMethod,
    customerEmail, promotionCodes, pluginPurchaseOriginId, attributionToken } = payload;
  const inline = shippingAddress && Object.fromEntries(Object.entries(shippingAddress).filter(([key]) =>
    ['label', 'firstName', 'lastName', 'phone', 'addressLine1', 'addressLine2', 'city', 'state', 'postalCode', 'country'].includes(key)));
  if (inline && typeof shippingAddress.fullName === 'string') {
    const [first, ...rest] = shippingAddress.fullName.trim().split(/\s+/);
    if (inline.firstName === undefined) inline.firstName = first;
    if (inline.lastName === undefined) inline.lastName = rest.join(' ') || inline.firstName;
  }
  return {
    source: { type: 'ITEMS', items: Array.isArray(items) ? items.map(({ fulfillmentData, ...item }) => ({
      ...item, ...(fulfillmentData === undefined ? {} : { fulfillmentInput: fulfillmentData }),
    })) : items },
    ...(inline ? { shippingAddress: { type: 'INLINE', address: inline } } : {}),
    taxAddress, shippingOptionId, paymentMethod, customerEmail, promotionCodes, pluginPurchaseOriginId, attributionToken,
  };
}

export function quoteFromItems(app: FastifyInstance, caller: Caller, payload: LoosePayload) {
  return app.inject({ method: 'POST', url: '/api/v1/checkout/quotes', headers: headersFor(caller), payload: quoteInputFromItems(payload) });
}

export function confirmQuote(app: FastifyInstance, caller: Caller, quote: Confirmation, idempotencyKey?: string) {
  return app.inject({ method: 'POST', url: '/api/v1/checkout/confirm',
    headers: { ...headersFor(caller), ...(idempotencyKey === undefined ? {} : { 'idempotency-key': idempotencyKey }) },
    payload: { quoteId: quote.quoteId, confirmationDigest: quote.confirmationDigest } });
}

/**
 * Create one real quotation, then confirm that exact quotation.
 *
 * For business fixtures that only need the created order, .json() projects a
 * successful confirmation's order as data. Errors retain their original HTTP
 * response; check exact success wire contracts via quoteFromItems/confirmQuote.
 */
export async function purchaseFromItems(app: FastifyInstance, caller: Caller, payload: LoosePayload) {
  const quote = await quoteFromItems(app, caller, payload);
  if (quote.statusCode !== 201) return quote;
  const confirmation = await confirmQuote(app, caller, quote.json().data, payload.idempotencyKey);
  if (confirmation.statusCode !== 200 && confirmation.statusCode !== 201) return confirmation;
  const payloadJson = confirmation.json();
  return Object.assign(Object.create(confirmation) as typeof confirmation, {
    json: () => ({ ...payloadJson, data: payloadJson.data.order }),
  });
}
