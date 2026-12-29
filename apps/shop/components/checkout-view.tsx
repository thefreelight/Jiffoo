'use client';

import { renderStorefrontPage } from './storefront-page';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { getNamespaceMessages } from 'shared/src/i18n/messages';
import type { common } from 'shared/src/i18n/messages/en/common';
import { addressFormValues, addressRequest, type Address, type TaxAddress, type Cart, type Quote, type SavedAddress, type FormalQuote } from '@/lib/checkout-types';
import type { ShopLocale } from '@/lib/locale';
import { formatMinor, formatPrice } from '@/lib/price';
import { storefrontMessages } from '@/lib/storefront-messages';
import { availabilityFetch, useShopAvailability } from '@/lib/client-availability';
import { addressFields, addressSchema, taxAddressFields, taxAddressSchema, type AddressField } from '@/lib/form-validation';
import { CheckoutSummary } from './checkout-summary';
import { CircleAlert } from 'lucide-react';
import Link from 'next/link';
import { purchaseConfirmation } from '@/lib/purchase-confirmation';
import { transactionTransport } from '@/lib/transaction-transport';
import { QuotedPurchaseReview } from './quoted-purchase-review';
import { CheckoutDeliveryChoice, PromotionInput } from './checkout-options';
import { defaultDelivery, deliveryCurrent, type AddressBook, type DeliveryChoice } from '@/lib/address-book';

export function CheckoutView({ cart, locale, address: initialAddress, countries, requiredCountries, email, currency, pluginPurchaseOriginId, book, guest = false }: {
  cart: Cart;
  locale: ShopLocale;
  address: SavedAddress | null;
  countries: Array<{ code: string; name: string }>;
  requiredCountries: string[];
  email: string;
  currency: string;
  pluginPurchaseOriginId?: string;
  book?: AddressBook;
  guest?: boolean;
}) {
  const t = storefrontMessages(locale).checkout;
  const copy = storefrontMessages(locale).s4;
  const router = useRouter();
  const feedback = getNamespaceMessages(locale, 'common') as typeof common;
  const paymentRequestKey = useRef('');
  const placingOrder = useRef(false);
  const quoting = useRef(false);
  const purchaseOrigin = useRef(pluginPurchaseOriginId);
  const [delivery, setDelivery] = useState<DeliveryChoice | null>(() => book ? defaultDelivery(book) : null);
  const [contact, setContact] = useState(email);
  const [promotion, setPromotion] = useState('');
  const [formal, setFormal] = useState<{ quote: FormalQuote; confirm: ReturnType<typeof purchaseConfirmation> }>();
  const form = useForm<Address>({ resolver: zodResolver(addressSchema(copy, requiredCountries)), shouldFocusError: true, defaultValues: addressFormValues(initialAddress) });
  const taxForm = useForm<TaxAddress>({ resolver: zodResolver(taxAddressSchema(copy)), shouldFocusError: true, defaultValues: { country: '', state: '', city: '', postalCode: '', addressLine1: '', addressLine2: '' } });
  const country = useWatch({ control: form.control, name: 'country' });
  const requiredRegion = requiredCountries.includes(country?.toUpperCase());
  const [quote, setQuote] = useState<Quote | null>(null);
  const [shippingOptionId, setShippingOptionId] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [paymentOrderId, setPaymentOrderId] = useState<string | null>(null);
  const [cartSnapshot, setCartSnapshot] = useState(cart);
  const [taxAddressRequired, setTaxAddressRequired] = useState(false);
  const [checkPaymentStatus, setCheckPaymentStatus] = useState(false);
  const [shippingAddressRequired, setShippingAddressRequired] = useState(false);
  const labels = ({
    en: { review: 'Review purchase', refresh: 'Refresh quote', expires: 'Expires', expired: 'Quote expired', unknown: 'We could not confirm the result. Check using the original request.', existing: 'Check your existing order before starting again.', promo: 'Promotion code', apply: 'Apply', clear: 'Clear', discount: 'Discount', oneTime: 'Use an address for this order only', default: 'Default', addressChanged: 'Select the updated address again.' },
    'zh-Hans': { review: '核对购买信息', refresh: '重新报价', expires: '有效期至', expired: '报价已过期', unknown: '结果尚未确认。请用原请求查询。', existing: '请先查看已有订单。', promo: '优惠码', apply: '应用', clear: '清除', discount: '优惠', oneTime: '仅使用本次地址', default: '默认', addressChanged: '请重新选择已更新的地址。' },
    'zh-Hant': { review: '核對購買資料', refresh: '重新報價', expires: '有效期至', expired: '報價已過期', unknown: '結果尚未確認。請用原請求查詢。', existing: '請先查看既有訂單。', promo: '優惠碼', apply: '套用', clear: '清除', discount: '優惠', oneTime: '只使用本次地址', default: '預設', addressChanged: '請重新選擇已更新的地址。' },
  })[locale];
  const saved = delivery?.kind === 'saved' ? book?.items.find(item => item.id === delivery.id && item.version === delivery.version) : undefined;
  const requiresAddress = shippingAddressRequired || !cartSnapshot.items.length || cartSnapshot.items.some(item => item.requiresShipping);
  const canPlaceOrder = Boolean(cartSnapshot.id && cartSnapshot.revision && cartSnapshot.items.length && quote?.total && !quote.taxUnavailable
    && quote.paymentMethods.some(method => method.providerSlug === paymentMethod)
    && (!guest || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.trim()))
    && (!quote.shippingOptions.length || quote.shippingOptions.some(option => option.id === shippingOptionId)));
  const availability = useShopAvailability(locale);
  useEffect(() => {
    if (taxAddressRequired) taxForm.setFocus('country');
  }, [taxAddressRequired, taxForm]);

  async function requestQuote(optionId?: string, errorOnFailure: string = t.genericError): Promise<Quote | null> {
    setQuote(null);
    try {
    const response = await availabilityFetch('/bff/checkout/quote', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...requestAddresses(), ...(optionId ? { shippingOptionId: optionId } : {}) }),
    });
    if (!response.ok) {
      const failure = await response.json();
      setQuote(null); setShippingOptionId(''); setPaymentMethod('');
      showFieldErrors(failure);
      const needsTaxAddress = failure.error?.code === 'VALIDATION_ERROR' && failure.error?.details?.issues?.length > 0
        && failure.error.details.issues.every((issue: { path?: string; code?: string }) => issue.path === 'taxAddress.country' && issue.code === 'TAX_ADDRESS_REQUIRED');
      setError(needsTaxAddress ? '' : failure.error?.code === 'ADMIN_ACCOUNT_NOT_FOR_SHOP' ? storefrontMessages(locale).account.adminAccountNotForShop : errorOnFailure);
      return null;
    }
    const result = (await response.json()).data as Quote;
    if (!result.paymentMethods.some(method => method.providerSlug === paymentMethod)) setPaymentMethod('');
    setQuote(result);
    return result;
    } catch (error) { setPaymentMethod(''); throw error; }
  }

  function requestAddresses() {
    return { ...(requiresAddress ? { shippingAddress: addressRequest(saved?.address ?? form.getValues()) } : {}), ...(taxAddressRequired ? { taxAddress: Object.fromEntries(Object.entries(taxForm.getValues()).filter(([, value]) => value.trim()).map(([key, value]) => [key, key === 'country' ? value.trim().toUpperCase() : value.trim()])) } : {}) };
  }

  function showFieldErrors(body: unknown) {
    const issues = (body as { error?: { details?: { issues?: Array<{ path?: string }> } } })?.error?.details?.issues ?? [];
    for (const issue of issues) {
      const [scope, field] = issue.path?.replace(/^\//, '').split(/[./]/) ?? [];
      if (scope === 'taxAddress' && taxAddressFields.includes(field as typeof taxAddressFields[number])) {
        setTaxAddressRequired(true); taxForm.setError(field as keyof TaxAddress, { type: 'server', message: copy.invalidField });
        if (taxAddressRequired) taxForm.setFocus(field as keyof TaxAddress);
      } else if (scope === 'shippingAddress' && addressFields.includes(field as AddressField)) {
        if (!requiresAddress) setShippingAddressRequired(true);
        form.setError(field as AddressField, { type: 'server', message: copy.invalidField }); form.setFocus(field as AddressField);
      }
    }
  }

  async function validateAddresses() {
    if (requiresAddress && delivery?.kind === 'saved' && (!book || !deliveryCurrent(book, delivery))) return false;
    if (requiresAddress && !saved && !await form.trigger(undefined, { shouldFocus: true })) return false;
    return !taxAddressRequired || await taxForm.trigger(undefined, { shouldFocus: true });
  }

  async function begin() {
    if (quoting.current || placingOrder.current || availability.blocked || paymentOrderId) return;
    quoting.current = true;
    availability.clear();
    setError('');
    try {
      if (!await validateAddresses()) return;
      setBusy(true);
      await requestQuote();
      setShippingOptionId(''); setPaymentMethod('');
    } catch (error) {
      if (!availability.capture(error)) { setShippingOptionId(''); setPaymentMethod(''); setError(t.genericError); }
    }
    finally { quoting.current = false; setBusy(false); }
  }

  async function selectShipping(id: string) {
    if (availability.blocked || paymentOrderId) return;
    availability.clear();
    setBusy(true); setError(''); setShippingOptionId(id);
    try {
      const next = await requestQuote(id);
      if (next && !next.paymentMethods.some((method) => method.providerSlug === paymentMethod)) setPaymentMethod('');
    } catch (error) { if (!availability.capture(error)) setError(t.genericError); }
    finally { setBusy(false); }
  }

  async function refreshCart() {
    setFormal(undefined); setQuote(null); setShippingOptionId(''); setPaymentMethod('');
    try {
      const result = await availabilityFetch('/bff/cart', { cache: 'no-store' });
      if (!result.ok) throw new Error('Cart refresh failed');
      setCartSnapshot((await result.json()).data as Cart);
      if (book) router.refresh();
      setError(promotion ? `${t.priceChanged} ${labels.promo}: ${promotion}` : t.priceChanged);
    } catch (failure) { if (!availability.capture(failure)) setError(t.genericError); }
  }

  async function reviewOrder() {
    if (placingOrder.current || quoting.current || availability.blocked || !canPlaceOrder || !cartSnapshot.id || !cartSnapshot.revision) return;
    placingOrder.current = true;
    setError('');
    try {
      if (!await validateAddresses()) return;
      setBusy(true);
      const { shippingAddress, taxAddress } = requestAddresses();
      const result = await availabilityFetch('/bff/checkout/quotes', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source: { type: 'CART', cartId: cartSnapshot.id, revision: cartSnapshot.revision },
          ...(shippingAddress ? { shippingAddress: saved ? { type: 'SAVED', id: saved.id, version: saved.version } : { type: 'INLINE', address: shippingAddress } } : {}),
          taxAddress, ...(shippingOptionId ? { shippingOptionId } : {}), paymentMethod,
          ...(guest ? { customerEmail: contact.trim() } : {}),
          ...(promotion ? { promotionCodes: [promotion] } : {}),
          ...(purchaseOrigin.current ? { pluginPurchaseOriginId: purchaseOrigin.current } : {}),
        }),
      });
      const body = await result.json();
      if (!result.ok || !body.success) {
        showFieldErrors(body);
        if (['QUOTE_CHANGED', 'OUT_OF_STOCK'].includes(body.error?.code)) await refreshCart();
        else setError(t.genericError);
        return;
      }
      const review = body.data as FormalQuote;
      const transport = transactionTransport((path, init) => availabilityFetch('/bff' + path, init));
      setFormal({ quote: review, confirm: purchaseConfirmation(review, transport.confirm, () => crypto.randomUUID()) });
    } catch (failure) { if (!availability.capture(failure)) setError(t.genericError); }
    finally { placingOrder.current = false; setBusy(false); }
  }

  async function startPayment(orderId: string, method: string) {
    if (placingOrder.current || availability.blocked || checkPaymentStatus) return;
    placingOrder.current = true;
    availability.clear();
    setBusy(true); setError('');
    setPaymentOrderId(orderId);
    try {
      const guestPath = `/${locale}/guest-order/${encodeURIComponent(orderId)}`;
      const successUrl = window.location.origin + (guest ? guestPath : `/${locale}/checkout/return?order=${encodeURIComponent(orderId)}`);
      const cancelUrl = window.location.origin + (guest ? guestPath : `/${locale}/checkout/cancel?order=${encodeURIComponent(orderId)}`);
      setPaymentOrderId(orderId);
      paymentRequestKey.current ||= crypto.randomUUID();
      const requestSession = () => availabilityFetch('/bff/payments/create-session' + (guest ? '?owner=guest' : ''), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, paymentMethod: method, idempotencyKey: paymentRequestKey.current, successUrl, cancelUrl }),
      });
      let sessionResponse = await requestSession();
      let sessionBody = await sessionResponse.json();
      if (!sessionResponse.ok && sessionBody.error?.code === 'PAYMENT_IDEMPOTENCY_CONFLICT' && sessionBody.error?.details?.creationExpired === true) {
        paymentRequestKey.current = crypto.randomUUID();
        sessionResponse = await requestSession(); sessionBody = await sessionResponse.json();
      }
      if (!sessionResponse.ok) {
        if (['PAYMENT_OUTCOME_UNKNOWN', 'PAYMENT_REQUIRES_REVIEW', 'PAYMENT_SESSION_STILL_CHARGEABLE', 'PAYMENT_ATTEMPT_OPEN'].includes(sessionBody.error?.code)) {
          setCheckPaymentStatus(true);
        }
        setError(sessionBody.error?.code === 'PAYMENT_OUTCOME_UNKNOWN' ? feedback.errors.paymentOutcomeUnknown
          : sessionBody.error?.code === 'PAYMENT_REQUIRES_REVIEW' ? feedback.errors.paymentRequiresReview
          : sessionBody.error?.code === 'PAYMENT_SESSION_STILL_CHARGEABLE' ? feedback.errors.paymentSessionStillChargeable
          : sessionBody.error?.code === 'PAYMENT_ATTEMPT_OPEN' ? feedback.errors.paymentAttemptOpen
          : sessionBody.error?.code === 'PAYMENT_REFERENCE_REQUIRED' ? feedback.errors.paymentReferenceRequired : t.genericError);
        return;
      }
      const action = sessionBody.data?.action as { type?: string; url?: string } | undefined;
      if (action?.type === 'redirect' && action.url) window.location.assign(action.url);
      else if (action?.type === 'instructions') window.location.assign(guest ? guestPath : `/${locale}/checkout/complete?order=${encodeURIComponent(orderId)}`);
      else { setCheckPaymentStatus(true); setError(storefrontMessages(locale).orders.resumeCheck); }
    } catch (error) {
      setCheckPaymentStatus(true);
      if (!availability.capture(error)) setError(t.genericError);
    }
    finally { placingOrder.current = false; setBusy(false); }
  }

  // The total of the quote is the amount the order computes, so the
  // storefront sends it as the expected total of the order.
  const total = quote?.total ? formatPrice(quote.total, locale, quote.currency) : '';
  const invalidate = () => { setFormal(undefined); setQuote(null); setShippingOptionId(''); setPaymentMethod(''); };
  const summary = formal ? <dl className="space-y-2">
    {formal.quote.lines.map((line, index) => <div key={index}><dt>{cartSnapshot.items.find(item => item.variantId === line.variantId)?.productName ?? line.variantId} × {line.quantity}</dt>
      <dd>{formatMinor(line.unitPriceMinor, locale, formal.quote.currency)}{line.discountMinor !== '0' && <> · {labels.discount} {formatMinor(line.discountMinor, locale, formal.quote.currency)}</>}</dd></div>)}
    {([[t.subtotal, formal.quote.totals.subtotalMinor], [labels.discount, formal.quote.totals.discountMinor], [t.shipping, formal.quote.totals.shippingMinor],
      [t.tax + ' (' + (formal.quote.totals.taxInclusive ? t.taxInclusive : t.taxExclusive) + ')', formal.quote.totals.taxMinor], [t.total, formal.quote.totals.totalMinor]] as const)
      .map(([label, amount]) => <div key={label} className="flex justify-between"><dt>{label}</dt><dd>{formatMinor(amount, locale, formal.quote.currency)}</dd></div>)}
  </dl> : <CheckoutSummary cart={cartSnapshot} quote={quote} shippingOptionId={shippingOptionId} locale={locale} currency={currency} />;
  const inputClass = 'h-10 w-full rounded-md border border-[var(--shop-border-strong)] bg-canvas px-3 aria-invalid:border-destructive';
  const mobileSummary = <details className="mb-5 rounded-lg border border-line p-4 md:hidden">
      <summary className="flex cursor-pointer justify-between gap-3 font-medium"><span>{copy.summary}</span><span className="tabular-nums">{total || formatPrice(cartSnapshot.subtotal, locale, currency)}</span></summary>
      <div className="pt-4">{summary}</div>
    </details>;
  const primary = <div className="space-y-8">
        {(availability.message || error) && <div role="alert" className="flex gap-2.5 rounded-lg border border-[var(--shop-core-destructive-line)] bg-[var(--shop-core-destructive-soft)] p-3.5 text-[13px]">
          <CircleAlert size={15} className="mt-0.5 shrink-0 text-destructive" aria-hidden="true" /><div>
          {error === t.paymentUnavailable && <p className="font-medium">{copy.unavailableTitle}</p>}
          <p>{availability.message || (error === t.paymentUnavailable ? copy.unavailableBody : error)}</p></div>
        </div>}
        {!formal && !paymentOrderId && <><section className="space-y-4"><h2 className="text-base font-semibold">{copy.contact}</h2>
          <label className="flex flex-col gap-1.5 text-[13px] font-medium">{storefrontMessages(locale).account.email}<input className={inputClass} type="email" value={contact} disabled={!guest || busy} onChange={event => { setContact(event.target.value); invalidate(); }} /></label>
        </section>
        {book && requiresAddress && <CheckoutDeliveryChoice book={book} value={delivery} oneTime={null}
          onSaved={choice => { setDelivery(choice); invalidate(); }}
          onOneTime={() => { setDelivery({ kind: 'one-time', address: form.getValues() }); invalidate(); }}
          copy={{ title: t.address, oneTime: labels.oneTime, default: labels.default, changed: labels.addressChanged }} />}
        <form noValidate onSubmit={event => { event.preventDefault(); return begin(); }} className="space-y-4">
          {shippingAddressRequired && <p role="status">{t.address}</p>}
          {taxAddressRequired && <p role="status">{t.taxAddressRequired}</p>}
          {requiresAddress && !saved && <fieldset disabled={busy || availability.blocked || !!paymentOrderId}>
            <legend className="mb-4 text-base font-semibold">{t.address}</legend>
            <div className="grid grid-cols-2 gap-3">
              {addressFields.map((field) => {
                const optional = field === 'addressLine2' || ((field === 'state' || field === 'postalCode') && !requiredRegion);
                const issue = form.formState.errors[field];
                const props = form.register(field, { onChange: invalidate });
                return <div key={field} className={['lastName', 'firstName', 'state', 'city'].includes(field) ? '' : 'col-span-2'}>
                  <div className="mb-1.5 flex gap-1 text-[13px]"><label htmlFor={`address-${field}`} className="font-medium">{t[field]}</label>{optional && <span className="text-subtle">{copy.optional}</span>}</div>
                  {field === 'country' ? <select id={`address-${field}`} {...props} aria-required={!optional} aria-invalid={!!issue} aria-describedby={issue ? `error-${field}` : undefined} className={inputClass}>
                    <option value="">{t.chooseCountry}</option>{countries.map(({ code, name }) => <option key={code} value={code}>{name}</option>)}
                  </select> : <input id={`address-${field}`} {...props} type={field === 'phone' ? 'tel' : 'text'} autoComplete={({ firstName: 'given-name', lastName: 'family-name', phone: 'tel', addressLine1: 'address-line1', addressLine2: 'address-line2', city: 'address-level2', state: 'address-level1', postalCode: 'postal-code' } as Record<string, string>)[field]}
                    aria-required={!optional} aria-invalid={!!issue} aria-describedby={issue ? `error-${field}` : undefined} className={inputClass} />}
                  {issue && <p id={`error-${field}`} role="alert" className="mt-1.5 text-xs text-destructive">{issue.message}</p>}
                </div>;
              })}
            </div>
          </fieldset>}
          {taxAddressRequired && <fieldset disabled={busy || availability.blocked || !!paymentOrderId} className="space-y-3">
            <legend>{t.taxAddress}</legend>
            {taxAddressFields.map(field => <label key={field} className="block text-[13px]">{t[field]}{field === 'country'
              ? <select {...taxForm.register(field, { onChange: invalidate })} aria-required="true" className={inputClass}><option value="">{t.chooseCountry}</option>{countries.map(country => <option key={country.code} value={country.code}>{country.name}</option>)}</select>
              : <input {...taxForm.register(field, { onChange: invalidate })} className={inputClass} />}
              {taxForm.formState.errors[field] && <span role="alert">{taxForm.formState.errors[field]?.message}</span>}
            </label>)}
          </fieldset>}
          <button type="submit" disabled={busy || availability.blocked || !!paymentOrderId} className="h-10 rounded-md border border-line px-[18px] disabled:opacity-45">{cartSnapshot.items.some(item => item.requiresShipping) ? t.getQuote : t.getTotal}</button>
        </form>
        {(cartSnapshot.items.some(item => item.requiresShipping) || !!quote?.shippingOptions.length) && <fieldset disabled={busy || availability.blocked || !!paymentOrderId} className="space-y-3">
          <legend className="mb-3 text-base font-semibold">{storefrontMessages(locale).orders.shippingMethod}</legend>
          {!quote && <p className="rounded-lg border border-line p-4 text-[13px] text-subtle">{copy.shippingPrompt}</p>}
          {quote?.shippingOptions.map((option) => <label key={option.id} className="flex cursor-pointer items-center gap-3 rounded-lg border border-[var(--shop-border-strong)] p-4 has-checked:border-ink">
            <input type="radio" name="shipping" className="size-4 accent-action" checked={shippingOptionId === option.id} onChange={() => void selectShipping(option.id)} />
            <span className="flex-1">{option.label}</span><span>{formatPrice(option.amount, locale, quote.currency)}</span>
          </label>)}
        </fieldset>}
        <fieldset disabled={busy || availability.blocked || !!paymentOrderId} className="space-y-3">
          <legend className="mb-3 text-base font-semibold">{t.payment}</legend>
          {!total && <p className="rounded-lg border border-line p-4 text-[13px] text-subtle">{quote?.taxUnavailable ? t.taxUnavailableNote : cartSnapshot.items.some(item => item.requiresShipping) || !!quote?.shippingOptions.length ? copy.paymentPrompt : t.getTotal}</p>}
          {total && quote?.paymentMethods.map((method) => <label key={method.providerSlug} className="flex cursor-pointer items-center gap-3 rounded-lg border border-[var(--shop-border-strong)] p-4 has-checked:border-ink">
            <input type="radio" name="payment" className="size-4 accent-action" checked={paymentMethod === method.providerSlug} onChange={() => setPaymentMethod(method.providerSlug)} /><span>{method.displayName}</span>
          </label>)}
        </fieldset>
        {total && <p role="status" aria-label={`${t.total} ${total}`} className="sr-only">{total}</p>}
        <PromotionInput discounts={[]} busy={busy} onApply={code => { setPromotion(code); setError(''); }} onClear={() => { setPromotion(''); setError(''); }}
          notice={promotion || undefined} copy={{ label: labels.promo, apply: labels.apply, clear: labels.clear, discounts: labels.discount }} />
        <button type="button" disabled={busy || availability.blocked || !canPlaceOrder} onClick={reviewOrder}
          className="h-12 w-full rounded-md bg-action px-6 text-[15px] font-medium text-action-ink disabled:opacity-45">{labels.review}</button></>}
        {formal && !paymentOrderId && <QuotedPurchaseReview quote={formal.quote} summary={summary} confirm={formal.confirm}
          onOrder={(id, recovered) => { if (recovered) setPaymentOrderId(id); else void startPayment(id, formal.quote.payment.paymentMethod); }}
          onRefresh={() => void refreshCart()} onEdit={() => setFormal(undefined)}
          existingOrder={<Link href={`/${locale}/${guest ? 'guest-order' : 'account/orders'}`}>{t.viewOrder}</Link>}
          copy={{ title: labels.review, expires: labels.expires, expired: labels.expired, confirm: copy.pay.replace('{amount}', formatMinor(formal.quote.totals.totalMinor, locale, formal.quote.currency)),
            changed: t.priceChanged, retry: storefrontMessages(locale).shop.retry, unknown: labels.unknown, existing: labels.existing, refresh: labels.refresh }} />}
        {paymentOrderId && <Link href={guest ? `/${locale}/guest-order/${encodeURIComponent(paymentOrderId)}` : `/${locale}/account/orders/${encodeURIComponent(paymentOrderId)}`}
          className="flex h-12 items-center justify-center rounded-md bg-action px-6 text-[15px] font-medium text-action-ink">{t.viewOrder}</Link>
        }
      </div>;
  const secondary = <><h2 className="mb-4 text-base font-semibold">{copy.summary}</h2>{summary}</>;
  return renderStorefrontPage({ kind: 'checkout', locale, title: t.checkout, primary, secondary, mobileSummary },
    <main className="mx-auto max-w-7xl px-4 pb-[72px] pt-9 md:px-8">
      <h1 className="sr-only">{t.checkout}</h1>{mobileSummary}
      <div className="grid items-start gap-7 md:grid-cols-[minmax(0,1fr)_380px] md:gap-12">{primary}
        <aside className="hidden rounded-lg border border-line bg-[var(--shop-core-raised)] p-6 md:sticky md:top-[88px] md:block">{secondary}</aside>
      </div>
    </main>);
}
