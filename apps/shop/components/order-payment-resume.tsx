'use client';

import { useRef, useState } from 'react';
import type { Order } from '@/lib/checkout-types';
import type { ShopLocale } from '@/lib/locale';
import { storefrontMessages } from '@/lib/storefront-messages';
import { availabilityFetch, useShopAvailability } from '@/lib/client-availability';

export function OrderPaymentResume({ order, locale, guest = false }: { order: Order; locale: ShopLocale; guest?: boolean }) {
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const availability = useShopAvailability(locale);
  const t = storefrontMessages(locale).orders;
  const protectedAttempt = ['UNKNOWN', 'CREATING', 'REQUIRES_REVIEW'].includes(order.paymentAttemptState ?? '');
  if (order.status !== 'PENDING' || order.paymentStatus !== 'PENDING') return null;
  async function resume() {
    if (inFlight.current || availability.blocked || needsRefresh || protectedAttempt) return;
    inFlight.current = true; setBusy(true); setError(''); availability.clear();
    try {
      const guestPath = `/${locale}/guest-order/${encodeURIComponent(order.id)}`;
      const response = await availabilityFetch('/bff/payments/resume' + (guest ? '?owner=guest' : ''), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: order.id,
          returnUrl: window.location.origin + (guest ? guestPath : `/${locale}/checkout/return?order=${encodeURIComponent(order.id)}`),
          cancelUrl: window.location.origin + (guest ? guestPath : `/${locale}/checkout/cancel?order=${encodeURIComponent(order.id)}`) }),
      });
      const result = await response.json();
      if (!response.ok) { setError(t.resumeCheck); setNeedsRefresh(true); return; }
      const action = result.data?.action;
      if (action?.type === 'redirect' && action.url) window.location.assign(action.url);
      else if (action?.type === 'instructions') window.location.assign(guest ? guestPath : `/${locale}/checkout/complete?order=${encodeURIComponent(order.id)}`);
      else { setError(t.resumeCheck); setNeedsRefresh(true); }
    } catch (failure) {
      if (!availability.capture(failure)) { setError(t.resumeCheck); setNeedsRefresh(true); }
    } finally { inFlight.current = false; setBusy(false); }
  }
  return <section className="space-y-3">
    <button type="button" disabled={busy || availability.blocked || needsRefresh || protectedAttempt} onClick={resume} className="h-10 rounded-md bg-action px-[18px] text-action-ink disabled:opacity-45">{t.resumePayment}</button>
    {order.paymentAttemptState === 'CREATING' && <p role="status">{t.resumeCheck}</p>}
    {(availability.message || error) && <p role="alert">{availability.message || error}</p>}
    {(needsRefresh || protectedAttempt) && <button type="button" onClick={() => window.location.reload()} className="text-action underline">{t.refreshPayment}</button>}
  </section>;
}
