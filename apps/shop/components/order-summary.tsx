import type { Order } from '@/lib/checkout-types';
import type { ShopLocale } from '@/lib/locale';
import { formatPrice } from '@/lib/price';
import { messages } from '@/lib/catalog';
import Link from 'next/link';
import { Check, LoaderCircle, X, FileText } from 'lucide-react';
import { paymentResult } from '@/lib/payment-result';
import { PaymentRefresh } from './payment-refresh';
import { orderStatusLabel, paymentStatusLabel } from '@/lib/order-labels';
import { pluginPageLabels } from 'shared/src/plugin-pages/labels';
import { renderStorefrontPage } from './storefront-page';
import { OrderRefundHistory } from './order-refunds';
import { OrderShipments } from './order-shipments';
import { OrderPaymentDeadline } from './order-payment-deadline';
import { CustomerOrderUnits } from './customer-order-units';
import type { CustomerOrderProgress } from '@/lib/customer-order-progress';
import { common as en } from 'shared/src/i18n/messages/en/common';
import { common as hans } from 'shared/src/i18n/messages/zh-Hans/common';
import { common as hant } from 'shared/src/i18n/messages/zh-Hant/common';

export function OrderSummary({ order, locale, timezone, cancelled = false, guest = false, progress }: {
  order: Order; locale: ShopLocale; timezone: string; cancelled?: boolean; guest?: boolean; progress?: CustomerOrderProgress;
}) {
  const t = messages(locale);
  const state = cancelled && order.status === 'PENDING' && order.paymentStatus === 'PENDING' && !['UNKNOWN', 'REQUIRES_REVIEW'].includes(order.paymentAttemptState ?? '')
    ? 'cancelled' : paymentResult(order);
  const money = (value: number) => formatPrice(value, locale, order.currency);
  const backToCart = state === 'cancelled';
  const feedback = ({ en, 'zh-Hans': hans, 'zh-Hant': hant })[locale].errors;
  const Icon = state === 'paid' || state === 'no-payment' ? Check : state === 'cancelled' ? X : state === 'manual' || state === 'refunded' ? FileText : LoaderCircle;
  const heading = <div className="flex flex-col items-center gap-3 text-center">
          <div className={`flex size-14 items-center justify-center rounded-full ${state === 'paid' ? 'bg-[var(--shop-success-soft)] text-[var(--shop-extras-success)]' : 'bg-highlight'}`}><Icon size={24} className={state === 'pending' ? 'animate-spin motion-reduce:animate-none' : ''} aria-hidden="true" /></div>
          <h1 className="text-[26px] font-semibold leading-tight tracking-tight">{state === 'refunded' || state === 'no-payment' ? paymentStatusLabel(locale, order.paymentStatus) : state === 'manual' ? t.checkout.paymentInstructions : t.s4[state]}</h1>
          {state !== 'paid' && state !== 'refunded' && state !== 'no-payment' && <p className="text-subtle">{state === 'cancelled'
            ? order.status === 'PENDING' && order.paymentStatus === 'PENDING' ? t.s4.cancellationBody
              : order.status === 'CANCELLED' ? orderStatusLabel(locale, order.status) : paymentStatusLabel(locale, order.paymentStatus)
            : state === 'manual' ? t.s4.manualBody : t.s4.pendingBody}</p>}
        </div>;
  const primary = <>{state !== 'cancelled' && <div className="space-y-4 rounded-lg border border-line p-6">
          <p className="flex flex-wrap justify-between gap-3 border-b border-line pb-4"><span className="text-subtle">{t.s4.orderNumber}</span><span className="break-all font-mono text-[13px]">{order.orderNumber}</span></p>
          <dl className="space-y-2.5">
            {order.items.map((item) => <div key={item.id} className="flex justify-between gap-3"><dt className="text-subtle">{item.productName}{item.variantName ? ` · ${item.variantName}` : ''} × {item.quantity}</dt><dd className="shrink-0 tabular-nums">{money(item.totalPrice)}</dd></div>)}
            <div className="flex justify-between"><dt className="text-subtle">{t.checkout.shipping}</dt><dd>{money(order.shippingAmount)}</dd></div>
            {order.taxAmount !== 0 && <div className="flex justify-between"><dt>{t.checkout.tax}</dt><dd>{money(order.taxAmount)}</dd></div>}
            <div className="flex justify-between border-t border-line pt-3 text-base font-semibold"><dt>{t.checkout.total}</dt><dd>{money(order.totalAmount)}</dd></div>
          </dl>
          {(state === 'pending' || state === 'manual') && order.paymentInstructions && <section aria-label={t.checkout.paymentInstructions}><p className="whitespace-pre-wrap text-subtle">{order.paymentInstructions}</p></section>}
        </div>}
        {order.refundRequired && <p role="status">{feedback.paymentRefundRequired}</p>}
        <OrderRefundHistory refunds={order.refunds} locale={locale} timezone={timezone} />
        {guest && <OrderShipments order={order} locale={locale} timezone={timezone} />}
        {guest && <CustomerOrderUnits progress={progress} items={order.items} locale={locale} />}
        {order.status === 'PENDING' && order.paymentStatus === 'PENDING' && order.unpaidExpiresAt &&
          <OrderPaymentDeadline deadline={order.unpaidExpiresAt} locale={locale} timezone={timezone} />}
      </>;
  const actions = <div className="flex flex-wrap justify-center gap-2.5">
          {order.pluginReturnTarget && /^\/apps\/[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*$/.test(order.pluginReturnTarget.path) &&
            <Link href={`/${locale}${order.pluginReturnTarget.path}`} className="flex h-10 items-center rounded-md border px-[18px]">{pluginPageLabels[locale].returnTo}: {order.pluginReturnTarget.title[locale]}</Link>}
          {!guest && <Link href={`/${locale}/account/orders/${order.id}`} className="flex h-10 items-center rounded-md bg-action px-[18px] text-action-ink">{t.checkout.viewOrder}</Link>}
          <Link href={backToCart ? `/${locale}/cart` : `/${locale}`} className="flex h-10 items-center rounded-md border border-[var(--shop-border-strong)] px-[18px]">{backToCart ? t.s4.backCart : t.s4.continueShopping}</Link>
        </div>;
  return <>
    {renderStorefrontPage({ kind: 'result', locale, heading, primary, actions },
      <main className="mx-auto min-h-[640px] max-w-7xl px-4 pb-24 pt-[72px] md:px-8">
        <div className="mx-auto flex max-w-[560px] flex-col gap-7">{heading}{primary}{actions}</div>
      </main>)}
    {(state === 'pending' || state === 'manual') && <PaymentRefresh order={order} locale={locale} guest={guest} />}
  </>;
}
