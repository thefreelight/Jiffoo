import { formatStoreDate } from 'shared/store-time';
import type { Order } from '@/lib/checkout-types';
import type { ShopLocale } from '@/lib/locale';
import { storefrontMessages } from '@/lib/storefront-messages';

const copy = {
  en: { parcel: 'Package', shippedAt: 'Shipped on', deliveredAt: 'Delivered on', PENDING: 'Awaiting shipment', SHIPPED: 'Shipped', DELIVERED: 'Delivered', FAILED: 'Delivery issue', CANCELLED: 'Cancelled' },
  'zh-Hans': { parcel: '包裹', shippedAt: '发出时间', deliveredAt: '签收时间', PENDING: '待发货', SHIPPED: '已发货', DELIVERED: '已送达', FAILED: '配送异常', CANCELLED: '已取消' },
  'zh-Hant': { parcel: '包裹', shippedAt: '寄出時間', deliveredAt: '簽收時間', PENDING: '待出貨', SHIPPED: '已出貨', DELIVERED: '已送達', FAILED: '配送異常', CANCELLED: '已取消' },
} as const;
const statuses = ['PENDING', 'SHIPPED', 'DELIVERED', 'FAILED', 'CANCELLED'] as const;

export function OrderShipments({ order, locale, timezone }: {
  order: Pick<Order, 'shipments' | 'items'>; locale: ShopLocale; timezone: string;
}) {
  if (!order.shipments?.length) return null;
  const labels = copy[locale];
  const products = new Map(order.items.map((item) => [item.id, item]));
  return <section className="rounded-lg border border-line p-5">
    <h3 className="mb-2 text-base font-semibold">{storefrontMessages(locale).orders.shipments}</h3>
    <ol className="divide-y divide-line">
      {order.shipments.map((shipment, index) => {
        const status = statuses.find(value => value === shipment.status);
        return <li key={shipment.id} className="space-y-1.5 py-3">
          <div className="flex flex-wrap justify-between gap-2"><h4 className="font-medium">{labels.parcel} {index + 1}</h4>{status && <span className="text-subtle">{labels[status]}</span>}</div>
          {(shipment.carrier || shipment.trackingNumber) && <p>{shipment.carrier && <span>{shipment.carrier} </span>}{shipment.trackingNumber && <span className="break-all font-mono">{shipment.trackingNumber}</span>}</p>}
          {shipment.shippedAt && <p className="text-sm text-subtle">{labels.shippedAt} <time dateTime={shipment.shippedAt}>{formatStoreDate(shipment.shippedAt, locale, timezone)}</time></p>}
          {shipment.deliveredAt && <p className="text-sm text-subtle">{labels.deliveredAt} <time dateTime={shipment.deliveredAt}>{formatStoreDate(shipment.deliveredAt, locale, timezone)}</time></p>}
          {shipment.items?.map(line => {
            const item = products.get(line.orderItemId);
            return item ? <p key={line.id} className="text-sm">{item.productName}{item.variantName && ` · ${item.variantName}`} × {line.quantity}</p> : null;
          })}
        </li>;
      })}
    </ol>
  </section>;
}
