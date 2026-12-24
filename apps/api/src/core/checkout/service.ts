import { ApiError } from '@/utils/api-errors';
import { CartService } from '@/core/cart/service';
import { systemSettingsService } from '@/core/settings/service';
import { declaresContract, getAllPluginPackages, getDefaultInstance, listProviders, resolveSingleProvider } from '@/core/extensions/registry';
import { PLUGIN_CONTRACT_VERSIONS, type PaymentV2Output, type TaxV1Output } from '@jiffoo/shared';
import { callContract } from '@/core/extensions/runtime/plugin-runtime';
import { ContractCallError } from '@/core/extensions/runtime/contract-errors';
import { recordPluginFailure } from '@/core/extensions/runtime/failure';
import { decimalToMinor, minorToDecimal, MoneyError } from '@/core/shared/money';
import { fulfillmentPlanForLines, type FulfillmentPlan } from '@/core/shared/fulfillment-policy';

import { buildTaxRequest, normalizeTaxAddress, type CommerceAddress as Address, type PricedLine as QuoteItem } from './tax-request';
import { validateTaxInput } from './tax-validation';
import type { OrderPricing } from './contracts';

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

  static async quote(userId: string, input: { shippingAddress?: Address; taxAddress?: Address; shippingOptionId?: string }) {
    const [cart, currency] = await Promise.all([CartService.getCart(userId), systemSettingsService.getShopCurrency()]);
    if (!cart.items.length) throw new ApiError('BAD_REQUEST');
    const items = cart.items.map((item) => ({ productId: item.productId, variantId: item.variantId, quantity: item.quantity, unitPriceMinor: this.amount(() => decimalToMinor(item.price, currency)) }));
    // The fulfilment plan of the cart comes from the product type of every
    // line, which the cart module projects. The quote of a cart that needs no
    // shipping quote offers no shipping option.
    const lines = await CartService.getLineFulfillments(userId);
    const plan = fulfillmentPlanForLines(lines);
    if (plan.requiresShippingAddress && !input.shippingAddress) throw new ApiError('VALIDATION_ERROR', { issues: [{ path: 'shippingAddress.country', code: 'required' }] });
    return this.quoteItems(currency, items, input, false, plan);
  }

  static async quoteItems(
    currency: string,
    items: Array<{ productId: string; variantId: string; quantity: number; unitPriceMinor: number }>,
    input: { shippingAddress?: Address; taxAddress?: Address; shippingOptionId?: string },
    allowUnavailableForOrder = false,
    plan?: Pick<FulfillmentPlan, 'requiresShippingQuote'>,
  ) {
    const requiresShippingQuote = plan?.requiresShippingQuote ?? true;
    const subtotalMinor = items.reduce((total, item) => total + item.unitPriceMinor * item.quantity, 0);
    const { shippingOptions, failedShippingSlugs } = await this.shippingQuotes(currency, items, input.shippingAddress, requiresShippingQuote);
    const paymentPackages = await getAllPluginPackages();
    const paymentMethods = (await Promise.all(paymentPackages.map(async ({ slug, manifestJson }) => {
      const description = await this.describePayment(slug, manifestJson, currency);
      return description && { providerSlug: slug, displayName: description.displayName, requiresManualConfirmation: description.requiresManualConfirmation };
    }))).filter((method): method is NonNullable<typeof method> => method !== null);
    if (!allowUnavailableForOrder && ((requiresShippingQuote && !shippingOptions.length) || !paymentMethods.length)) unavailableProvider();
    // A quote that needs no shipping quote offers no shipping option, so a
    // shipping option of the request is not resolved either. The quote still
    // carries the tax and the total the client can rely on: the tax does not
    // need a shipping option, and the order compares the expected total of
    // the request with the tax the order computes.
    if (!requiresShippingQuote) {
      return this.quoteWithTax(currency, items, input, shippingOptions, paymentMethods, 0);
    }
    if (!input.shippingOptionId) return { currency, subtotal: this.amount(() => minorToDecimal(subtotalMinor, currency)), shippingOptions, paymentMethods };
    const selected = shippingOptions.find((option) => option.id === input.shippingOptionId);
    if (!selected) {
      if (allowUnavailableForOrder && failedShippingSlugs.has(input.shippingOptionId.split(':')[0]))
        return { currency, subtotal: this.amount(() => minorToDecimal(subtotalMinor, currency)), shippingOptions, paymentMethods };
      throw new ApiError('SHIPPING_OPTION_UNAVAILABLE');
    }
    return this.quoteWithTax(currency, items, input, shippingOptions, paymentMethods, selected.amountMinor);
  }

  /** Price the selected providers against Order's authoritative lines before it starts its write transaction. */
  static async priceOrder(
    currency: string,
    items: QuoteItem[],
    input: { shippingAddress?: Address; taxAddress?: Partial<Address>; shippingOptionId?: string; paymentMethod: string },
    requiresShippingQuote: boolean,
  ): Promise<OrderPricing> {
    const taxAddress = validateTaxInput(() => normalizeTaxAddress(input.taxAddress, input.shippingAddress));
    const { shippingOptions, failedShippingSlugs } = await this.shippingQuotes(currency, items, input.shippingAddress, requiresShippingQuote);
    const shipping = requiresShippingQuote ? shippingOptions.find(option => option.id === input.shippingOptionId) : undefined;
    if (requiresShippingQuote && !shipping) {
      if (!input.shippingOptionId || failedShippingSlugs.has(input.shippingOptionId.split(':')[0])) {
        throw new ApiError('SHIPPING_METHOD_UNAVAILABLE');
      }
      throw new ApiError('SHIPPING_OPTION_UNAVAILABLE');
    }
    const pkg = (await getAllPluginPackages()).find(candidate => candidate.slug === input.paymentMethod);
    const payment = pkg ? await this.describePayment(pkg.slug, pkg.manifestJson, currency) : null;
    if (!payment) throw new ApiError('PAYMENT_METHOD_UNAVAILABLE');
    if (shipping) this.assertNonNegativePluginAmount(shipping.amountMinor, 'shipping');
    const tax = await this.calculateTax(currency, items, shipping?.amountMinor ?? 0, () => taxAddress, 'order');
    if (tax === null) throw new ApiError('CONTRACT_CALL_FAILED');
    const amounts = tax ?? { pricesIncludeTax: false, lines: items.map((_, index) => ({ lineId: String(index), taxMinor: 0 })), totalTaxMinor: 0 };
    this.assertNonNegativePluginAmount(amounts.totalTaxMinor, 'tax');
    for (const line of amounts.lines) this.assertNonNegativePluginAmount(line.taxMinor, 'tax');
    return { shipping: shipping ?? null, unpaidTimeoutMinutes: payment.unpaidTimeoutMinutes, tax: amounts };
  }

  private static async describePayment(slug: string, manifest: Parameters<typeof declaresContract>[0], currency: string): Promise<PaymentV2Output<'describe'> | null> {
    const instance = await getDefaultInstance(slug);
    if (!instance?.enabled || !declaresContract(manifest, 'payment')) return null;
    try {
      const description = await callContract(slug, 'payment', PLUGIN_CONTRACT_VERSIONS.payment, 'describe', { storeCurrency: currency }) as PaymentV2Output<'describe'>;
      return description.supportedCurrencies.includes(currency) ? description : null;
    } catch (error) {
      await excludeFailedProvider(slug, 'payment', error);
      return null;
    }
  }

  private static async shippingQuotes(currency: string, items: QuoteItem[], address: Address | undefined, requiresShippingQuote: boolean) {
    if (!requiresShippingQuote) return { shippingOptions: [], failedShippingSlugs: new Set<string>() };
    if (!address) throw new ApiError('VALIDATION_ERROR', { issues: [{ path: 'shippingAddress.country', code: 'required' }] });
    const subtotalMinor = items.reduce((total, item) => total + item.unitPriceMinor * item.quantity, 0);
    const shippingProviders = await listProviders('shipping');
    const failedShippingSlugs = new Set<string>();
    const shippingOptions = (await Promise.all(shippingProviders.map(async (provider) => {
      let result: { options: Array<{ id: string; label: string; amountMinor: number; estimatedDays?: { min: number; max: number } }> };
      try {
        result = await callContract(provider.pluginSlug, 'shipping', PLUGIN_CONTRACT_VERSIONS.shipping, 'quote', { currency, items, subtotalMinor, address: contractAddress(address) }) as typeof result;
      } catch (error) {
        await excludeFailedProvider(provider.pluginSlug, 'shipping', error);
        failedShippingSlugs.add(provider.pluginSlug);
        return [];
      }
      return result.options.map((option) => ({ id: `${provider.pluginSlug}:${option.id}`, providerSlug: provider.pluginSlug, label: option.label, amount: this.amount(() => minorToDecimal(option.amountMinor, currency)), amountMinor: option.amountMinor, estimatedDays: option.estimatedDays }));
    }))).flat();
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
  ) {
    const subtotalMinor = items.reduce((total, item) => total + item.unitPriceMinor * item.quantity, 0);
    const tax = await this.calculateTax(currency, items, shippingMinor, () => normalizeTaxAddress(input.taxAddress, input.shippingAddress), 'checkout');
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
  ): Promise<TaxV1Output<'calculate'> | undefined | null> {
    const provider = await resolveSingleProvider('tax');
    if (!provider) return undefined;
    const request = validateTaxInput(() => buildTaxRequest(currency, items, shippingMinor, address()));
    try {
      return await callContract(provider.pluginSlug, 'tax', PLUGIN_CONTRACT_VERSIONS.tax, 'calculate', request) as TaxV1Output<'calculate'>;
    } catch (error) {
      await excludeFailedProvider(provider.pluginSlug, 'tax', error, source);
      if (source === 'order') {
        throw new ApiError(providerFailureReason(error) === 'PLUGIN_TIMEOUT' ? 'PLUGIN_TIMEOUT' : 'CONTRACT_CALL_FAILED');
      }
      return null;
    }
  }
}
