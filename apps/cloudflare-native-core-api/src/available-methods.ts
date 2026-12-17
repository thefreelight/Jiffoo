import { epayConfigured } from './checkout';
import { nativePaymentModules } from './native-plugin-modules/payments';
import { getNativePluginConfig } from './plugin-settings';
import { stripeHostedChannelMethods } from './stripe-hosted-channels';

interface AvailableMethodsEnv {
  DB: D1Database;
  STRIPE_SECRET_KEY?: SecretsStoreSecret | string;
  STRIPE_WEBHOOK_SECRET?: SecretsStoreSecret | string;
  // Comma-separated Stripe payment method types the store offers as methods of their own.
  STRIPE_HOSTED_CHANNELS?: string;
  // The store's easy-pay account (see epayConfigured in checkout.ts).
  EPAY_GATEWAY?: string;
  EPAY_PID?: string;
  EPAY_KEY?: string;
}

interface PluginInstanceRow {
  enabled: number;
  config_json: string;
  encrypted_secrets_json: string;
}

interface StripeMethodEntry {
  pluginSlug: 'stripe';
  name: 'stripe';
  displayName: 'Stripe';
  icon: 'credit-card';
  supportedCurrencies: string[];
  isLive: boolean;
  clientConfig: { publishableKey?: string };
}

function object(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

async function instance(env: AvailableMethodsEnv, slug: string): Promise<PluginInstanceRow | null> {
  return env.DB.prepare(
    "SELECT enabled, config_json, encrypted_secrets_json FROM native_plugin_instances WHERE plugin_slug = ?1 AND instance_key = 'default'",
  ).bind(slug).first<PluginInstanceRow>();
}

export function stripeMethod(row: PluginInstanceRow | null): StripeMethodEntry | null {
  if (!row || row.enabled !== 1) return null;
  const config = object(row.config_json);
  const secrets = object(row.encrypted_secrets_json);
  const legacyPublishableKey = typeof config.publishableKey === 'string' ? config.publishableKey.trim() : '';
  const mode = config.mode === 'live' || config.mode === 'test'
    ? config.mode
    : legacyPublishableKey.startsWith('pk_live_') ? 'live' : 'test';
  const publishableKey = typeof config[`${mode}PublishableKey`] === 'string'
    ? String(config[`${mode}PublishableKey`]).trim()
    : legacyPublishableKey;
  const secretKey = secrets[`${mode}SecretKey`] ?? secrets.secretKey;
  const webhookSecret = secrets[`${mode}WebhookSecret`] ?? secrets.webhookSecret;
  if (!new RegExp(`^pk_${mode}_`).test(publishableKey) || !secretKey || !webhookSecret) return null;
  return {
    pluginSlug: 'stripe',
    name: 'stripe',
    displayName: 'Stripe',
    icon: 'credit-card',
    supportedCurrencies: ['USD'],
    isLive: mode === 'live',
    clientConfig: { publishableKey },
  };
}

async function bindingValue(binding: AvailableMethodsEnv['STRIPE_SECRET_KEY']): Promise<string> {
  if (!binding) return '';
  return typeof binding === 'string' ? binding : await binding.get();
}

// Mirrors the checkout secret resolution: when no enabled stripe plugin
// instance is stored in D1, Secrets Store bindings still authorize the
// hosted Stripe Checkout flow, so the method must stay listed for shoppers.
export function stripeBindingMethod(secretKey: string, webhookSecret: string): StripeMethodEntry | null {
  const trimmedSecret = secretKey.trim();
  const trimmedWebhook = webhookSecret.trim();
  if (!trimmedSecret || !trimmedWebhook) return null;
  const isLive = /^sk_live_/.test(trimmedSecret);
  if (!new RegExp(`^sk_${isLive ? 'live' : 'test'}_`).test(trimmedSecret)) return null;
  return {
    pluginSlug: 'stripe',
    name: 'stripe',
    displayName: 'Stripe',
    icon: 'credit-card',
    supportedCurrencies: ['USD'],
    isLive,
    clientConfig: {},
  };
}

export async function tryNativeAvailableMethods(
  request: Request,
  env: AvailableMethodsEnv,
): Promise<Response | null> {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);
  if (url.pathname === '/api/v1/payments/available-methods') {
    let method = stripeMethod(await instance(env, 'stripe'));
    if (!method) {
      const [secretKey, webhookSecret] = await Promise.all([
        bindingValue(env.STRIPE_SECRET_KEY),
        bindingValue(env.STRIPE_WEBHOOK_SECRET),
      ]);
      method = stripeBindingMethod(secretKey, webhookSecret);
    }
    const methods: unknown[] = method ? [method] : [];
    // The easy-pay gateway — Alipay / WeChat through the store's own gateway account — is a way
    // to pay as soon as it is configured. The storefront sends it back as paymentMethod 'epay'
    // and the core opens the gateway's page on /payments/epay/session. Left out here, a store
    // that takes only this way of paying looked like one that takes none.
    if (epayConfigured(env)) {
      // The gateway settles CNY, and USD at the instance's conversion rate (see epayCnyAmount).
      methods.push({
        pluginSlug: 'epay',
        name: 'epay',
        displayName: 'Alipay / WeChat Pay',
        icon: 'wallet',
        supportedCurrencies: ['CNY', 'USD'],
        isLive: true,
      });
    }
    // The Stripe methods that only exist on Stripe's hosted page, each a method of its own.
    methods.push(...stripeHostedChannelMethods(method, env.STRIPE_HOSTED_CHANNELS));
    // Each payment module compiled into the worker adds its method while it is enabled and usable.
    for (const module of nativePaymentModules()) {
      if (!module.paymentMethod) continue;
      const plugin = await getNativePluginConfig(env as never, module.id);
      if (!plugin?.enabled) continue;
      const entry = await module.paymentMethod(plugin.config);
      if (entry) methods.push({ name: module.id, ...entry });
    }
    return Response.json({ success: true, data: methods }, {
      headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-payment-methods' },
    });
  }
  if (url.pathname === '/api/v1/shipping/available-methods') {
    const shipping = await instance(env, 'shipping');
    const methods = shipping?.enabled === 1 ? [{
      methodId: 'standard',
      methodName: 'Standard Shipping',
      description: 'Standard tracked shipping',
      rate: 0,
      currency: 'USD',
      estimatedDays: null,
      isFree: true,
      pluginSlug: 'shipping',
    }] : [];
    return Response.json({ success: true, data: methods }, {
      headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-shipping-methods' },
    });
  }
  return null;
}
