import { notFound } from 'next/navigation';
import Link from 'next/link';
import { OrderSummary } from '@/components/order-summary';
import { OrderPaymentResume } from '@/components/order-payment-resume';
import { requireLocale } from '@/lib/catalog';
import { guestOrder, guestOrderProgress, orderPaymentChoices } from '@/lib/server-checkout';
import { matchCustomerOrderProgress, projectCustomerOrder } from '@/lib/customer-order-progress';

export default async function GuestOrderPage({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { id, locale: rawLocale } = await params;
  const { locale, context } = await requireLocale(rawLocale);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) notFound();
  const [order, details] = await Promise.all([guestOrder(id), guestOrderProgress(id)]);
  if (!order || order.id !== id) notFound();
  const progress = matchCustomerOrderProgress(order, details);
  const projected = projectCustomerOrder(order, progress);
  const paymentChoices = await orderPaymentChoices(projected, true);
  return <><OrderSummary order={projected} locale={locale} timezone={context.timezone} guest progress={progress} />
    <div className="mx-auto max-w-xl space-y-3 px-4 pb-10"><OrderPaymentResume order={projected} locale={locale} guest choices={paymentChoices} />
      <Link href={`/${locale}/guest-order?purpose=claim`}>{({ en: 'Request a claim link', 'zh-Hans': '申请领取链接', 'zh-Hant': '申請領取連結' })[locale]}</Link></div></>;
}
