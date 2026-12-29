import { ApiError } from '@/utils/api-errors';
import { CartService, type CartOwner } from '@/core/cart/service';
import { systemSettingsService } from '@/core/settings/service';
import { createCheckoutProviderDiscovery, resolveSingleProvider } from '@/core/extensions/registry';
import { PLUGIN_CONTRACT_VERSIONS, type PaymentV2Output, type TaxV1Output } from '@jiffoo/shared';
import { callContract, type CheckoutStageObserver } from '@/core/extensions/runtime/plugin-runtime';
import { ContractCallError } from '@/core/extensions/runtime/contract-errors';
import { recordPluginFailure } from '@/core/extensions/runtime/failure';
import { decimalToMinor, minorToDecimal, MoneyError } from '@/core/shared/money';
import { fulfillmentPlanForLines, type FulfillmentPlan } from '@/core/shared/fulfillment-policy';

import { buildTaxRequest, normalizeTaxAddress, type CommerceAddress as Address, type PricedLine as QuoteItem } from './tax-request';
import { validateTaxInput } from './tax-validation';
import type { OrderPricing } from './contracts';

type ProviderDiscovery = ReturnType<typeof createCheckoutProviderDiscovery>;
type CheckoutStage = 'cart' | 'currency' | 'fulfillment' | 'shipping-discovery' | 'shipping-provider' | 'payment-discovery' | 'payment-provider' | 'tax-discovery' | 'tax-provider';
async function timed<T>(timing: CheckoutStageObserver | undefined, stage: CheckoutStage, work: () => T): Promise<Awaited<T>> {
  if (!timing) return await work();
  const start = performance.now();
  try { return await work(); }
  finally { timing(stage, performance.now() - start); }
}

/** A shipping option of a quote. */
type QuoteShippingOption = {
  id: string;
  providerSlug: string;
  label: string;
  amount: string;
  amountMinor: number;
  estimatedDays?: { min: number; max: number };
};

/** A payment method of a quote. */
type QuotePaymentMethod = { providerSlug: string; displayName: string; requiresManualConfirmation: boolean };

function contractAddress(address: Address) {
  return { country: address.country, region: address.state, city: address.city, postalCode: address.postalCode, line1: address.addressLine1, line2: address.addressLine2 };
}

function unavailableProvider(): never {
  throw new ContractCallError('CONTRACT_CALL_FAILED', 'Checkout provider is temporarily unavailable');
}

/**
 * The reason of a failed provider.
 *
 * The reason is the code of the contract error, so the monitoring reads one
 * vocabulary. A failure that is not a contract error is a failure of the
 * provider as well, and its internal message never reaches the client.
 */
function providerFailureReason(error: unknown): string {
  return error instanceof ContractCallError ? error.code : 'CONTRACT_CALL_FAILED';
}

/**
 * The exclusion of a provider the module could not use.
 *
 * The failure of the provider is recorded for the operator and the exclusion
 * is logged with the same event and the same context fields as every other
 * module of the Core, so one monitoring rule covers every failed provider.
 * The helper stays inside the module: the modules do not expose their
 * internals to each other.
 */
async function excludeFailedProvider(slug: string, contract: 'shipping' | 'payment' | 'tax', error: unknown, source: 'order' | 'checkout' = 'checkout'): Promise<void> {
  const reason = providerFailureReason(error);
  if (reason !== 'PLUGIN_DISABLED') await recordPluginFailure(slug, error, source);
  console.error(JSON.stringify({ event: 'provider_excluded', slug, reason, contract }));
}

export class CheckoutService {
  /**
   * A bad amount is a validation failure of the request, not an internal
   * error: the quote answers it with the validation error of the repository.
   * The money module keeps its own diagnostic, the reason and the detail of
   * the amount it could not convert.
   */
  private static amount<T>(convert: () => T): T {
    try { return convert(); }
    catch (error) { if (error instanceof MoneyError) throw new ApiError('VALIDATION_ERROR'); throw error; }
  }

  static async quote(owner: CartOwner, input: { shippingAddress?: Address; taxAddress?: Address; shippingOptionId?: string }, timing?: CheckoutStageObserver) {
    const [lines, currency] = await Promise.all([
      timed(timing, 'cart', () => CartService.getCheckoutLines(owner)),
      timed(timing, 'currency', () => systemSettingsService.getShopCurrency()),
    ]);
    if (!lines.length) throw new ApiError('BAD_REQUEST');
    const items = lines.map((item) => ({ productId: item.productId, variantId: item.variantId, quantity: item.quantity, unitPriceMinor: this.amount(() => decimalToMinor(item.price, currency)) }));
    // The fulfilment plan of the cart comes from the product type of every
    // line, which the cart module projects. The quote of a cart that needs no
    // shipping quote offers no shipping option.
    const plan = await timed(timing, 'fulfillment', () => fulfillmentPlanForLines(lines));
    if (plan.requiresShippingAddress && !input.shippingAddress) throw new ApiError('VALIDATION_ERROR', { issues: [{ path: 'shippingAddress.country', code: 'required' }] });
    return this.quoteItems(currency, items, input, false, plan, timing);
  }

  static async quoteItems(
    currency: string,
    items: Array<{ productId: string; variantId: string; quantity: number; unitPriceMinor: number }>,
    input: { shippingAddress?: Address; taxAddress?: Address; shippingOptionId?: string },
    allowUnavailableForOrder = false,
    plan?: Pick<FulfillmentPlan, 'requiresShippingQuote'>,
    timing?: CheckoutStageObserver,
  ) {
    const requiresShippingQuote = plan?.requiresShippingQuote ?? true;
    const subtotalMinor = items.reduce((total, item) => total + item.unitPriceMinor * item.quantity, 0);
    const providers = createCheckoutProviderDiscovery();
    const { shippingOptions, failedShippingSlugs } = await this.shippingQuotes(currency, items, input.shippingAddress, requiresShippingQuote, providers, timing);
    const paymentSlugs = await timed(timing, 'payment-discovery', () => providers.payment());
    const paymentMethods = (await timed(timing, 'payment-provider', () => Promise.all(paymentSlugs.map(async slug => {
      const description = await this.describePayment(slug, currency, timing);
      return description && { providerSlug: slug, displayName: description.displayName, requiresManualConfirmation: description.requiresManualConfirmation };
    })))).filter((method): method is NonNullable<typeof method> => method !== null);
    if (!allowUnavailableForOrder && ((requiresShippingQuote && !shippingOptions.length) || !paymentMethods.length)) unavailableProvider();
    // A quote that needs no shipping quote offers no shipping option, so a
    // shipping option of the request is not resolved either. The quote still
    // carries the tax and the total the client can rely on: the tax does not
    // need a shipping option, and the order compares the expected total of
    // the request with the tax the order computes.
    if (!requiresShippingQuote) {
      return this.quoteWithTax(currency, items, input, shippingOptions, paymentMethods, 0, timing);
    }
    if (!input.shippingOptionId) return { currency, subtotal: this.amount(() => minorToDecimal(subtotalMinor, currency)), shippingOptions, paymentMethods };
    const selected = shippingOptions.find((option) => option.id === input.shippingOptionId);
    if (!selected) {
      if (allowUnavailableForOrder && failedShippingSlugs.has(input.shippingOptionId.split(':')[0]))
        return { currency, subtotal: this.amount(() => minorToDecimal(subtotalMinor, currency)), shippingOptions, paymentMethods };
      throw new ApiError('SHIPPING_OPTION_UNAVAILABLE');
    }
    return this.quoteWithTax(currency, items, input, shippingOptions, paymentMethods, selected.amountMinor, timing);
  }

  /** Price the selected providers against Order's authoritative lines before it starts its write transaction. */
  static async priceOrder(
    currency: string,
    items: QuoteItem[],
    input: { shippingAddress?: Address; taxAddress?: Partial<Address>; shippingOptionId?: string; paymentMethod: string },
    requiresShippingQuote: boolean,
  ): Promise<OrderPricing> {
    const taxAddress = validateTaxInput(() => normalizeTaxAddress(input.taxAddress, input.shippingAddress));
    const providers = createCheckoutProviderDiscovery();
    const { shippingOptions, failedShippingSlugs } = await this.shippingQuotes(currency, items, input.shippingAddress, requiresShippingQuote, providers);
    const shipping = requiresShippingQuote ? shippingOptions.find(option => option.id === input.shippingOptionId) : undefined;
    if (requiresShippingQuote && !shipping) {
      if (!input.shippingOptionId || failedShippingSlugs.has(input.shippingOptionId.split(':')[0])) {
        throw new ApiError('SHIPPING_METHOD_UNAVAILABLE');
      }
      throw new ApiError('SHIPPING_OPTION_UNAVAILABLE');
    }
    const paymentSlugs = await providers.payment();
    const eligible = await Promise.all(paymentSlugs.map(async method => ({ method, description: await this.describePayment(method, currency) })));
    const payment = eligible.find(candidate => candidate.method === input.paymentMethod)?.description;
    if (!payment) throw new ApiError('PAYMENT_METHOD_UNAVAILABLE');
    if (shipping) this.assertNonNegativePluginAmount(shipping.amountMinor, 'shipping');
    const tax = await this.calculateTax(currency, items, shipping?.amountMinor ?? 0, () => taxAddress, 'order');
    if (tax === null) throw new ApiError('CONTRACT_CALL_FAILED');
    const amounts = tax ?? { pricesIncludeTax: false, lines: items.map((_, index) => ({ lineId: String(index), taxMinor: 0 })), totalTaxMinor: 0 };
    this.assertNonNegativePluginAmount(amounts.totalTaxMinor, 'tax');
    for (const line of amounts.lines) this.assertNonNegativePluginAmount(line.taxMinor, 'tax');
    const configured = await systemSettingsService.getSetting('checkout.paymentDeadlineMinutes');
    const minutes = typeof configured === 'number' ? configured : 30;
    if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 1440) throw new ApiError('VALIDATION_ERROR');
    const paymentAccounts = eligible.flatMap(({ method, description }) => description?.account ? [{ method, account: description.account }] : [])
      .sort((a, b) => a.method < b.method ? -1 : a.method > b.method ? 1 : 0);
    return { shipping: shipping ?? null, paymentAccount: payment.account, paymentAccounts, unpaidTimeoutMinutes: minutes, tax: amounts };
  }

  private static async describePayment(slug: string, currency: string, timing?: CheckoutStageObserver): Promise<PaymentV2Output<'describe'> | null> {
    try {
      const description = await callContract(slug, 'payment', PLUGIN_CONTRACT_VERSIONS.payment, 'describe', { storeCurrency: currency }, undefined, timing) as PaymentV2Output<'describe'>;
      return description.supportedCurrencies.includes(currency) ? description : null;
    } catch (error) {
      await excludeFailedProvider(slug, 'payment', error);
      return null;
    }
  }

  private static async shippingQuotes(currency: string, items: QuoteItem[], address: Address | undefined, requiresShippingQuote: boolean, providers: ProviderDiscovery, timing?: CheckoutStageObserver) {
    if (!requiresShippingQuote) return { shippingOptions: [], failedShippingSlugs: new Set<string>() };
    if (!address) throw new ApiError('VALIDATION_ERROR', { issues: [{ path: 'shippingAddress.country', code: 'required' }] });
    const subtotalMinor = items.reduce((total, item) => total + item.unitPriceMinor * item.quantity, 0);
    const shippingProviders = await timed(timing, 'shipping-discovery', () => providers.shipping());
    const failedShippingSlugs = new Set<string>();
    const shippingOptions = (await timed(timing, 'shipping-provider', () => Promise.all(shippingProviders.map(async (provider) => {
      let result: { options: Array<{ id: string; label: string; amountMinor: number; estimatedDays?: { min: number; max: number } }> };
      try {
        result = await callContract(provider.pluginSlug, 'shipping', PLUGIN_CONTRACT_VERSIONS.shipping, 'quote', { currency, items, subtotalMinor, address: contractAddress(address) }, undefined, timing) as typeof result;
      } catch (error) {
        await excludeFailedProvider(provider.pluginSlug, 'shipping', error);
        failedShippingSlugs.add(provider.pluginSlug);
        return [];
      }
      return result.options.map((option) => ({ id: `${provider.pluginSlug}:${option.id}`, providerSlug: provider.pluginSlug, label: option.label, amount: this.amount(() => minorToDecimal(option.amountMinor, currency)), amountMinor: option.amountMinor, estimatedDays: option.estimatedDays }));
    })))).flat();
    return { shippingOptions, failedShippingSlugs };
  }

  /**
   * The tax and the total of a quote.
   *
   * The tax of a quote does not need a shipping option, so a quote that
   * offers no shipping option carries the tax and the total as well. The
   * total is the amount the order of the quote computes, so a client can
   * send it as the expected total of the order.
   *
   * The tax provider is isolated like the shipping and the payment
   * providers: a tax provider whose contract call fails is excluded, its
   * failure is recorded, and the quote answers with an unknown tax instead
   * of failing as a whole. The quote never reports an unknown tax as the
   * zero tax of a store without a tax provider.
   */
  private static async quoteWithTax(
    currency: string,
    items: QuoteItem[],
    input: { shippingAddress?: Address; taxAddress?: Address },
    shippingOptions: QuoteShippingOption[],
    paymentMethods: QuotePaymentMethod[],
    shippingMinor: number,
    timing?: CheckoutStageObserver,
  ) {
    const subtotalMinor = items.reduce((total, item) => total + item.unitPriceMinor * item.quantity, 0);
    const tax = await this.calculateTax(currency, items, shippingMinor, () => normalizeTaxAddress(input.taxAddress, input.shippingAddress), 'checkout', timing);
    if (tax === undefined) return { currency, subtotal: this.amount(() => minorToDecimal(subtotalMinor, currency)), shippingOptions, paymentMethods, tax: '0', taxInclusive: false, total: this.amount(() => minorToDecimal(subtotalMinor + shippingMinor, currency)) };
    if (tax === null) return { currency, subtotal: this.amount(() => minorToDecimal(subtotalMinor, currency)), shippingOptions, paymentMethods, taxUnavailable: true as const };
    return { currency, subtotal: this.amount(() => minorToDecimal(subtotalMinor, currency)), shippingOptions, paymentMethods, tax: this.amount(() => minorToDecimal(tax.totalTaxMinor, currency)), taxInclusive: tax.pricesIncludeTax, total: this.amount(() => minorToDecimal(subtotalMinor + shippingMinor + (tax.pricesIncludeTax ? 0 : tax.totalTaxMinor), currency)) };
  }

  private static assertNonNegativePluginAmount(amount: number, source: 'shipping' | 'tax'): void {
    if (!Number.isFinite(amount) || amount < 0) {
      throw Object.assign(new ApiError('VALIDATION_ERROR'), { message: `The ${source} provider returned an invalid amount` });
    }
  }

  /**
   * No provider means zero tax. A failed configured provider means unknown
   * tax: the storefront can still show its options, but Order cannot charge.
   */
  private static async calculateTax(
    currency: string, items: QuoteItem[], shippingMinor: number, address: () => Address | undefined, source: 'checkout' | 'order',
    timing?: CheckoutStageObserver,
  ): Promise<TaxV1Output<'calculate'> | undefined | null> {
    // A missing provider means zero tax. Verify this after the earlier provider calls.
    const provider = await timed(timing, 'tax-discovery', () => resolveSingleProvider('tax'));
    if (!provider) return undefined;
    const request = validateTaxInput(() => buildTaxRequest(currency, items, shippingMinor, address()));
    try {
      return await timed(timing, 'tax-provider', () => callContract(provider.pluginSlug, 'tax', PLUGIN_CONTRACT_VERSIONS.tax, 'calculate', request, undefined, timing));
    } catch (error) {
      await excludeFailedProvider(provider.pluginSlug, 'tax', error, source);
      if (source === 'order') {
        throw new ApiError(providerFailureReason(error) === 'PLUGIN_TIMEOUT' ? 'PLUGIN_TIMEOUT' : 'CONTRACT_CALL_FAILED');
      }
      return null;
    }
  }
}
