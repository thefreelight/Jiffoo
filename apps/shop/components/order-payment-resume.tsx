'use client';

import { useRef, useState } from 'react';
import type { Order } from '@/lib/checkout-types';
import type { ShopLocale } from '@/lib/locale';
import { storefrontMessages } from '@/lib/storefront-messages';
import { availabilityFetch, useShopAvailability } from '@/lib/client-availability';
import { paymentSessionDestination, paymentSessionFeedback } from '@/lib/payment-session-feedback';
import { canReadOrderPaymentChannels, type OrderPaymentChoices } from '@/lib/order-payment-channels';

const labels = {
  en: { check: 'Check previous payment', channels: 'Payment channels', submit: 'Pay with selected channel', unavailable: 'No payment channel is currently available.', readError: 'Payment options could not be confirmed. Refresh the order.' },
  'zh-Hans': { check: '核对先前的付款', channels: '支付渠道', submit: '使用所选渠道付款', unavailable: '目前没有可用的支付渠道。', readError: '无法确认支付选项，请刷新订单。' },
  'zh-Hant': { check: '核對先前的付款', channels: '付款渠道', submit: '使用所選渠道付款', unavailable: '目前沒有可用的付款渠道。', readError: '無法確認付款選項，請重新整理訂單。' },
} as const;

type Operation = { kind: 'recover' } | { kind: 'start'; pluginSlug: string };

export function OrderPaymentResume({ order, locale, guest = false, choices }: {
  order: Order; locale: ShopLocale; guest?: boolean; choices?: OrderPaymentChoices;
}) {
  const inFlight = useRef(false);
  const awaitingRefresh = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [selected, setSelected] = useState('');
  const availability = useShopAvailability(locale);
  const t = storefrontMessages(locale).orders;
  const copy = labels[locale];
  if (!canReadOrderPaymentChannels(order)) return null;
  const canRecover = choices?.recovery.status === 'AVAILABLE' || choices?.recovery.status === 'QUERY_REQUIRED';
  const canStart = (pluginSlug: string) => choices?.channels.some(channel => channel.pluginSlug === pluginSlug && channel.eligible === true);
  const hasEligible = choices?.channels.some(channel => channel.eligible === true);
  const disabled = busy || availability.blocked || needsRefresh;
  const reason = (code: string | null) => paymentSessionFeedback(code, locale, t.resumeCheck).message;

  async function perform(operation: Operation) {
    if (inFlight.current || awaitingRefresh.current || availability.blocked) return;
    if (operation.kind === 'recover' ? !canRecover : !canStart(operation.pluginSlug)) return;
    inFlight.current = true; setBusy(true); setError(''); availability.clear();
    function requireRefresh(message?: string) {
      awaitingRefresh.current = true;
      setNeedsRefresh(true);
      if (message) setError(message);
    }
    try {
      const queryOrder = encodeURIComponent(order.id);
      const guestPath = `/${locale}/guest-order/${queryOrder}`;
      const returnUrl = window.location.origin + (guest ? guestPath : `/${locale}/checkout/return?order=${queryOrder}`);
      const cancelUrl = window.location.origin + (guest ? guestPath : `/${locale}/checkout/cancel?order=${queryOrder}`);
      const path = operation.kind === 'recover' ? 'resume' : 'create-session';
      const body = operation.kind === 'recover'
        ? { orderId: order.id, returnUrl, cancelUrl, existingOnly: true }
        : { orderId: order.id, paymentMethod: operation.pluginSlug, idempotencyKey: crypto.randomUUID(), successUrl: returnUrl, cancelUrl };
      const response = await availabilityFetch('/bff/payments/' + path + (guest ? '?owner=guest' : ''), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok) {
        requireRefresh(paymentSessionFeedback(result.error?.code, locale, t.resumeCheck).message);
        return;
      }
      const destination = paymentSessionDestination(result.data?.action, guest ? guestPath : `/${locale}/checkout/complete?order=${queryOrder}`);
      if (!destination) { requireRefresh(t.resumeCheck); return; }
      requireRefresh();
      window.location.assign(destination);
    } catch (failure) {
      requireRefresh(availability.capture(failure) ? undefined : t.resumeCheck);
    } finally { inFlight.current = false; setBusy(false); }
  }
  const actionClass = 'min-h-10 rounded-md bg-action px-[18px] text-action-ink disabled:opacity-45';
  return <section className="space-y-3" aria-label={copy.channels}>
    {!choices && <p role="alert">{copy.readError}</p>}
    {choices?.recovery.status === 'QUERY_REQUIRED' && choices.recovery.reason && <p role="status">{reason(choices.recovery.reason)}</p>}
    {canRecover && <button type="button" disabled={disabled} onClick={() => perform({ kind: 'recover' })} className={actionClass}>
      {choices?.recovery.status === 'QUERY_REQUIRED' ? copy.check : t.resumePayment}
    </button>}
    {choices?.channels.length ? <fieldset disabled={disabled} className="space-y-2">
      <legend className="font-semibold">{copy.channels}</legend>
      {choices.channels.map(channel => <label key={channel.pluginSlug} className="flex items-start gap-2 text-sm">
        <input type="radio" name="order-payment-channel" value={channel.pluginSlug}
          disabled={!channel.eligible} checked={selected === channel.pluginSlug} onChange={() => setSelected(channel.pluginSlug)} />
        <span>{channel.displayName}{!channel.eligible && <span className="block text-subtle">{reason(channel.reason)}</span>}</span>
      </label>)}
      {hasEligible && <button type="button" disabled={disabled || !canStart(selected)} className={actionClass}
        onClick={() => perform({ kind: 'start', pluginSlug: selected })}>{copy.submit}</button>}
    </fieldset> : choices && !canRecover ? <p role="status">
      {choices.recovery.reason ? paymentSessionFeedback(choices.recovery.reason, locale, copy.unavailable).message : copy.unavailable}
    </p> : null}
    {(availability.message || error) && <p role="alert">{availability.message || error}</p>}
    {(!choices || needsRefresh || !hasEligible && !canRecover) && <button type="button" onClick={() => window.location.reload()} className="text-action underline">{t.refreshPayment}</button>}
  </section>;
}
