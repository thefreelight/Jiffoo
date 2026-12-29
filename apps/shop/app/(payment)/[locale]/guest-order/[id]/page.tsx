import { notFound } from 'next/navigation';
import Link from 'next/link';
import { OrderSummary } from '@/components/order-summary';
import { OrderPaymentResume } from '@/components/order-payment-resume';
import { requireLocale } from '@/lib/catalog';
import { guestOrder } from '@/lib/server-checkout';

export default async function GuestOrderPage({ params }: { params: Promise<{ locale: string; id: string }> }) {
  const { id, locale: rawLocale } = await params;
  const { locale, context } = await requireLocale(rawLocale);
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) notFound();
  const order = await guestOrder(id);
  if (!order) notFound();
  return <><OrderSummary order={order} locale={locale} timezone={context.timezone} guest />
    <div className="mx-auto max-w-xl space-y-3 px-4 pb-10"><OrderPaymentResume order={order} locale={locale} guest />
      <Link href={`/${locale}/guest-order?purpose=claim`}>{({ en: 'Request a claim link', 'zh-Hans': '申请领取链接', 'zh-Hant': '申請領取連結' })[locale]}</Link></div></>;
}
