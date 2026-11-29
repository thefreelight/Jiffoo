/**
 * Ways to pay that Stripe only offers on its own hosted page — WeChat Pay and Alipay among them.
 * A storefront that opens the card form in place, and an app that presents the native payment
 * sheet, never show that page, so a shopper has no way to reach those methods. An instance names
 * the ones it wants in `STRIPE_HOSTED_CHANNELS` (a comma-separated list of Stripe payment method
 * types). Each is then listed as a method of its own, and the hosted page the shopper is sent to
 * for it offers that one way to pay.
 */

const DISPLAY_NAMES: Record<string, string> = {
  wechat_pay: 'WeChat Pay',
  alipay: 'Alipay',
};

const PAYMENT_METHOD_TYPE = /^[a-z][a-z0-9_]{0,39}$/;

/** The payment method types the instance offers as methods of their own, in the order they are named. */
export function stripeHostedChannels(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const types: string[] = [];
  for (const part of raw.split(',')) {
    const type = part.trim().toLowerCase();
    if (type && PAYMENT_METHOD_TYPE.test(type) && !types.includes(type)) types.push(type);
  }
  return types;
}

/** The hosted channel a session request names, or null when it names none the instance offers. */
export function stripeHostedChannel(raw: unknown, paymentMethod: unknown): string | null {
  if (typeof paymentMethod !== 'string') return null;
  return stripeHostedChannels(raw).find((type) => type === paymentMethod) ?? null;
}

export function stripeHostedChannelDisplayName(type: string): string {
  return DISPLAY_NAMES[type] ?? type.replace(/_/g, ' ');
}

export interface StripeHostedChannelEntry {
  pluginSlug: 'stripe';
  /** The payment method type: what the shopper's client sends back as `paymentMethod`. */
  name: string;
  displayName: string;
  icon: 'wallet';
  supportedCurrencies: string[];
  isLive: boolean;
  clientConfig: Record<string, never>;
}

/** One method for each hosted channel, once Stripe itself is a method the shopper can choose. */
export function stripeHostedChannelMethods(
  stripe: { supportedCurrencies: string[]; isLive: boolean } | null,
  raw: unknown,
): StripeHostedChannelEntry[] {
  if (!stripe) return [];
  return stripeHostedChannels(raw).map((type) => ({
    pluginSlug: 'stripe',
    name: type,
    displayName: stripeHostedChannelDisplayName(type),
    icon: 'wallet',
    supportedCurrencies: [...stripe.supportedCurrencies],
    isLive: stripe.isLive,
    clientConfig: {},
  }));
}
