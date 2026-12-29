import type { Order } from '@/lib/checkout-types';
import type { CustomerOrderProgress } from '@/lib/customer-order-progress';
import type { ShopLocale } from '@/lib/locale';
import { formatMinor } from '@/lib/price';

const copy = {
  en: { title: 'Fulfillment progress', unit: 'Unit', discount: 'Discount', net: 'Merchandise', tax: 'Item tax', WAITING_FUNDS: 'Waiting for payment', READY: 'Ready for fulfillment', IN_PROGRESS: 'In progress', UNKNOWN: 'Delivery status unconfirmed', DELIVERED: 'Delivered', FAILED: 'Delivery failed', CANCELLED: 'Cancelled' },
  'zh-Hans': { title: '履约进度', unit: '第', discount: '折扣', net: '商品净额', tax: '商品税', WAITING_FUNDS: '等待付款', READY: '待履约', IN_PROGRESS: '处理中', UNKNOWN: '交付状态待确认', DELIVERED: '已交付', FAILED: '交付失败', CANCELLED: '已取消' },
  'zh-Hant': { title: '履約進度', unit: '第', discount: '折扣', net: '商品淨額', tax: '商品稅', WAITING_FUNDS: '等待付款', READY: '待履約', IN_PROGRESS: '處理中', UNKNOWN: '交付狀態待確認', DELIVERED: '已交付', FAILED: '交付失敗', CANCELLED: '已取消' },
} as const;

export function CustomerOrderUnits({ progress, items, locale }: {
  progress?: CustomerOrderProgress; items: Order['items']; locale: ShopLocale;
}) {
  if (progress?.evidence !== 'UNIT_LEVEL' || !progress.units.length) return null;
  const labels = copy[locale];
  const money = (minor: string) => formatMinor(minor, locale, progress.currency);
  const groups = new Map<string, CustomerOrderProgress['units']>();
  for (const unit of progress.units) {
    const items = groups.get(unit.orderItemId) ?? [];
    items.push(unit);
    groups.set(unit.orderItemId, items);
  }
  return <section aria-label={labels.title} className="space-y-2 rounded-lg border border-line p-5">
    <h3 className="font-semibold">{labels.title}</h3>
    {items.map(item => {
      const units = groups.get(item.id);
      if (!units?.length) return null;
      return <details key={item.id}>
        <summary className="cursor-pointer">{item.productName}{item.variantName && ` · ${item.variantName}`} · {units.filter(unit => unit.status === 'DELIVERED').length}/{units.length} {labels.DELIVERED}</summary>
        <ul className="mt-2 divide-y divide-line">
          {units.map(unit => <li key={unit.unitId} className="space-y-1 py-2">
            <p>{locale === 'en' ? `${labels.unit} ${unit.ordinal}` : `${labels.unit} ${unit.ordinal} 件`} · {labels[unit.status]}</p>
            <p className="text-sm text-subtle">{labels.net} {money(unit.merchandiseNetMinor)} · {labels.tax} {money(unit.itemTaxMinor)}
              {unit.discountMinor !== '0' && <> · {labels.discount} {money(unit.discountMinor)}</>}</p>
          </li>)}
        </ul>
      </details>;
    })}
  </section>;
}
