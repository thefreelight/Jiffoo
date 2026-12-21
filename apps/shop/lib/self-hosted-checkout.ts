import { selfHostedRequest } from './self-hosted-commerce';

export type CoreShippingAddress = {
  firstName: string;
  lastName: string;
  phone: string;
  addressLine1: string;
  city: string;
  state?: string;
  postalCode?: string;
  country: string;
};
export type CoreTaxAddress = Partial<Pick<CoreShippingAddress, 'addressLine1' | 'city' | 'state' | 'postalCode'>> & { country: string };
export type CoreCheckoutItem = { productId: string; variantId: string; quantity: number };
export type CoreQuote = {
  currency: string;
  subtotal: string;
  total?: string;
  taxUnavailable?: boolean;
  shippingOptions: Array<{ id: string; label: string; amount: string }>;
  paymentMethods: Array<{ providerSlug: string; displayName: string }>;
};
type QuoteInput = { shippingAddress?: CoreShippingAddress; taxAddress?: CoreTaxAddress; shippingOptionId?: string };
export type CorePaymentAction = { type: 'redirect'; url: string } | { type: 'instructions'; text: string };

export const coreCheckout = {
  quote: (input: QuoteInput) => selfHostedRequest<CoreQuote>('POST', '/checkout/quote', input),
  order(items: CoreCheckoutItem[], quote: CoreQuote, input: QuoteInput, paymentMethod: string, idempotencyKey: string, pluginPurchaseOriginId?: string) {
    if (!quote.total || quote.taxUnavailable || !quote.paymentMethods.some(method => method.providerSlug === paymentMethod)) {
      throw new Error('A complete Core quote and an offered payment method are required.');
    }
    if (quote.shippingOptions.length && !quote.shippingOptions.some(option => option.id === input.shippingOptionId)) {
      throw new Error('The selected shipping option must be present in the Core quote.');
    }
    return selfHostedRequest<{ id: string; orderNumber: string }>('POST', '/orders', {
      items, ...input, shippingOptionId: input.shippingOptionId || 'none:none', paymentMethod,
      expectedTotal: quote.total, idempotencyKey, ...(pluginPurchaseOriginId ? { pluginPurchaseOriginId } : {}),
    });
  },
  startPayment: (input: { orderId: string; paymentMethod: string; idempotencyKey: string; successUrl: string; cancelUrl: string }) =>
    selfHostedRequest<{ action: CorePaymentAction }>('POST', '/payments/create-session', input),
};
