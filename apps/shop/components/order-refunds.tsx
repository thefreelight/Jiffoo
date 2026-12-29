import type { Order } from '@/lib/checkout-types';
import type { ShopLocale } from '@/lib/locale';
import { formatStoreDate } from 'shared';

export type CustomerRefundView = {
  id: string;
  amount: string;
  currency: string;
  status: 'completed' | 'pending' | 'failed';
  date?: { value: string; label: string };
};

export function OrderRefunds({ items, copy }: {
  items: CustomerRefundView[];
  copy: Record<'title' | CustomerRefundView['status'], string>;
}) {
  if (!items.length) return null;
  return <section aria-label={copy.title} className="rounded-lg border border-line p-5">
    <h3 className="font-semibold">{copy.title}</h3>
    <ul className="mt-2 space-y-2">
      {items.map(item => <li key={item.id} className="flex flex-wrap justify-between gap-2">
        <span>{copy[item.status]}{item.date && <> · <time dateTime={item.date.value}>{item.date.label}</time></>}</span>
        <span className="tabular-nums">{item.amount} {item.currency}</span>
      </li>)}
    </ul>
  </section>;
}
const labels = {
  en: { title: 'Refunds', completed: 'Refund completed', pending: 'Refund pending', failed: 'Refund failed' },
  'zh-Hans': { title: '退款', completed: '退款已完成', pending: '退款处理中', failed: '退款失败' },
  'zh-Hant': { title: '退款', completed: '退款已完成', pending: '退款處理中', failed: '退款失敗' },
} as const;

export function OrderRefundHistory({ refunds, locale, timezone }: { refunds: Order['refunds']; locale: ShopLocale; timezone: string }) {
  return <OrderRefunds copy={labels[locale]} items={(refunds ?? []).map((row, index) => ({
    id: String(index), amount: row.amount, currency: row.currency, status: row.status,
    date: { value: row.occurredAt, label: formatStoreDate(row.occurredAt, locale, timezone) },
  }))} />;
}
