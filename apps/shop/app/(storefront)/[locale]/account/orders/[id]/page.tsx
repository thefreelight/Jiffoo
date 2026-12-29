import { notFound, redirect } from 'next/navigation';
import { requireLocale } from '@/lib/catalog';
import { accountProfile } from '@/lib/server-account';
import { customerData, customerOrder, orderPaymentChoices } from '@/lib/server-checkout';
import { OrderDetail } from '@/components/order-detail';
import { matchCustomerOrderProgress } from '@/lib/customer-order-progress';
import { CoreHttpError } from '@/lib/core-errors';

export default async function OrderDetailPage({ params }: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale: rawLocale, id } = await params;
  const { locale, context } = await requireLocale(rawLocale);
  if (!/^c[a-z0-9]{24}$/.test(id)) notFound();
  if (!(await accountProfile())) redirect(`/${locale}/login?next=${encodeURIComponent(`/${locale}/account/orders/${id}`)}`);
  const order = await customerOrder(id);
  if (!order || order.id !== id) notFound();
  const [details, paymentChoices] = await Promise.all([customerData<unknown>(`/orders/${encodeURIComponent(id)}/advanced`).catch(error => {
    if (error instanceof CoreHttpError && error.status === 404) return null;
    throw error;
  }), orderPaymentChoices(order)]);
  const progress = matchCustomerOrderProgress(order, details);
  return <OrderDetail initialOrder={order} locale={locale} timezone={context.timezone} progress={progress} paymentChoices={paymentChoices} />;
}
