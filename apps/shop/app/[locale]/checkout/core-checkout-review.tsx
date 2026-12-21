'use client';

import { useEffect, useRef, useState } from 'react';
import { coreCheckout, type CoreCheckoutItem, type CoreQuote, type CoreShippingAddress, type CoreTaxAddress } from '@/lib/self-hosted-checkout';

type Props = {
  locale: string;
  items: CoreCheckoutItem[];
  shippingAddress?: CoreShippingAddress;
  initialPaymentMethod?: string;
  purchaseOriginId?: string;
  onBack: () => void;
  text: (key: string, fallback: string) => string;
};

export function CoreCheckoutReview(props: Props) {
  const { locale, items, shippingAddress, initialPaymentMethod, purchaseOriginId, onBack, text } = props;
  const [quote, setQuote] = useState<CoreQuote>();
  const [shippingOptionId, setShippingOption] = useState('');
  const [paymentMethod, setPaymentMethod] = useState(initialPaymentMethod ?? '');
  const [taxAddress, setTaxAddress] = useState<CoreTaxAddress>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [order, setOrder] = useState<{ id: string; orderNumber: string }>();
  const [instructions, setInstructions] = useState('');
  const started = useRef(false);
  const inFlight = useRef(false);
  const orderKey = useRef('');
  const paymentKey = useRef('');
  const placedOrder = useRef<{ id: string; orderNumber: string } | undefined>(undefined);

  const genericError = text('common.errors.general', 'Something went wrong. Please try again.');
  const orderHref = order ? `/${locale}/orders/${encodeURIComponent(order.id)}` : undefined;
  const address = { shippingAddress, taxAddress };
  const amount = (value: string, currency: string) =>
    new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(value));

  async function refreshQuote(optionId = shippingOptionId) {
    setQuote(undefined);
    const result = await coreCheckout.quote({ ...address, shippingOptionId: optionId || undefined });
    if (!result.success || !result.data) {
      const details = result.error?.details as { issues?: { code?: string }[] } | undefined;
      if (details?.issues?.some(issue => issue.code === 'TAX_ADDRESS_REQUIRED')) {
        setTaxAddress(previous => previous ?? { country: '' });
      }
      setNotice(result.error?.message || genericError);
      return;
    }
    const next = result.data;
    setQuote(next);
    setShippingOption(next.shippingOptions.some(option => option.id === optionId) ? optionId : '');
    setPaymentMethod(previous => next.paymentMethods.some(method => method.providerSlug === previous)
      ? previous
      : next.paymentMethods[0]?.providerSlug ?? '');
    if (next.taxUnavailable) setNotice(text('common.errors.checkoutUnavailable', 'The store could not confirm the tax amount. Please request a new quote.'));
  }

  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setNotice('');
    try { await action(); }
    catch { setNotice(genericError); }
    finally { inFlight.current = false; setBusy(false); }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void run(refreshQuote);
    // The draft belongs to one review. Editing the checkout form starts another review.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submitOrder() {
    if (!quote?.total || !paymentMethod || instructions) return;
    await run(async () => {
      if (!placedOrder.current) {
        orderKey.current ||= crypto.randomUUID();
        const outcome = await coreCheckout.order(items, quote, {
          ...address, shippingOptionId: shippingOptionId || undefined,
        }, paymentMethod, orderKey.current, purchaseOriginId);
        if (!outcome.success || !outcome.data) {
          if (['QUOTE_CHANGED', 'SHIPPING_METHOD_UNAVAILABLE', 'PAYMENT_METHOD_UNAVAILABLE'].includes(outcome.error?.code ?? '')) {
            orderKey.current = '';
            await refreshQuote(outcome.error?.code === 'SHIPPING_METHOD_UNAVAILABLE' ? '' : shippingOptionId);
          }
          setNotice(outcome.error?.message || genericError);
          return;
        }
        placedOrder.current = outcome.data;
        setOrder(outcome.data);
      }

      const id = placedOrder.current.id;
      const returnUrl = new URL(`/${locale}/orders/${encodeURIComponent(id)}`, window.location.origin);
      const cancelUrl = new URL(returnUrl);
      returnUrl.searchParams.set('payment', 'return');
      cancelUrl.searchParams.set('payment', 'cancel');
      const start = () => coreCheckout.startPayment({
        orderId: id, paymentMethod, idempotencyKey: paymentKey.current,
        successUrl: returnUrl.href, cancelUrl: cancelUrl.href,
      });
      paymentKey.current ||= crypto.randomUUID();
      let payment = await start();
      if (!payment.success && payment.error?.code === 'PAYMENT_IDEMPOTENCY_CONFLICT' && payment.error.details?.creationExpired === true) {
        paymentKey.current = crypto.randomUUID();
        payment = await start();
      }
      if (!payment.success || !payment.data) {
        setNotice(payment.error?.message || genericError);
        return;
      }
      const action = payment.data.action;
      if (action.type === 'redirect') {
        const url = new URL(action.url);
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid payment destination.');
        window.location.assign(url.href);
      } else {
        setInstructions(action.text);
      }
    });
  }

  const locked = Boolean(order) || Boolean(orderKey.current);
  const payable = Boolean(quote?.total && !quote.taxUnavailable && paymentMethod && (!quote.shippingOptions.length || shippingOptionId));
  return (
    <section aria-labelledby="core-checkout-review" className="mx-auto w-full max-w-2xl space-y-4 px-4 py-8">
      <h1 id="core-checkout-review" className="text-2xl font-semibold">{text('shop.checkout.review', 'Review order')}</h1>
      {notice && <p role="alert">{notice}</p>}
      {!order && taxAddress && (
        <fieldset disabled={busy || locked} className="space-y-2">
          <legend>{text('shop.checkout.taxAddress', 'Tax address')}</legend>
          {(['country', 'state', 'city', 'postalCode', 'addressLine1'] as const).map(field => (
            <label key={field} className="flex flex-col">
              {text(`shop.checkout.${field}`, { country: 'Country code', state: 'State or province', city: 'City', postalCode: 'Postal code', addressLine1: 'Street address' }[field])}
              <input className="border p-2" value={taxAddress[field] ?? ''} maxLength={field === 'country' ? 2 : undefined}
                onChange={event => {
                  const value = field === 'country' ? event.target.value.toUpperCase() : event.target.value;
                  setTaxAddress({ ...taxAddress, [field]: value });
                  setQuote(undefined);
                }} />
            </label>
          ))}
        </fieldset>
      )}
      {!order && quote && (
        <>
          {quote.shippingOptions.length > 0 && (
            <fieldset disabled={busy || locked} className="space-y-2">
              <legend>{text('shop.checkout.shippingMethod', 'Shipping method')}</legend>
              {quote.shippingOptions.map(option => (
                <label key={option.id} className="block">
                  <input type="radio" name="core-shipping" checked={shippingOptionId === option.id}
                    onChange={() => { setShippingOption(option.id); void run(() => refreshQuote(option.id)); }} />
                  {' '}{option.label} — {amount(option.amount, quote.currency)}
                </label>
              ))}
            </fieldset>
          )}
          <fieldset disabled={busy || locked} className="space-y-2">
            <legend>{text('shop.checkout.paymentMethod', 'Payment method')}</legend>
            {quote.paymentMethods.map(method => (
              <label key={method.providerSlug} className="block">
                <input type="radio" name="core-payment" checked={paymentMethod === method.providerSlug}
                  onChange={() => setPaymentMethod(method.providerSlug)} />
                {' '}{method.displayName}
              </label>
            ))}
          </fieldset>
          {quote.total && <p className="font-semibold">{text('shop.checkout.total', 'Total')}: {amount(quote.total, quote.currency)}</p>}
        </>
      )}
      {order && <p>{text('shop.checkout.orderNumber', 'Order')}: {order.orderNumber}</p>}
      {instructions && <p role="status" className="whitespace-pre-wrap">{instructions}</p>}
      <div className="flex flex-wrap gap-3">
        {!locked && <button type="button" disabled={busy} onClick={onBack}>{text('common.actions.back', 'Back')}</button>}
        {!locked && !quote && (
          <button type="button" disabled={busy || Boolean(taxAddress && !/^[A-Z]{2}$/.test(taxAddress.country))}
            onClick={() => void run(refreshQuote)}>{text('shop.checkout.refreshQuote', 'Get quote')}</button>
        )}
        {!instructions && (quote || order) && (
          <button className="rounded border px-4 py-2" type="button" disabled={busy || (!order && !payable)}
            onClick={() => void submitOrder()}>
            {order ? text('shop.checkout.resumePayment', 'Continue payment') : text('shop.checkout.placeOrder', 'Place order')}
          </button>
        )}
        {orderHref && <a href={orderHref}>{text('shop.checkout.viewOrder', 'View order')}</a>}
      </div>
    </section>
  );
}
