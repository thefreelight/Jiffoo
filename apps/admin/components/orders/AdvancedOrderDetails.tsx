import type { AdvancedOrderProjection, AdminOrderItemDTO } from 'shared';
import { decimalRefund } from '@/lib/refund-contract';
import { OrderExecutionHistory } from './OrderExecutionHistory';

type Unit = AdvancedOrderProjection['units'][number];
type Locale = 'en' | 'zh-Hans' | 'zh-Hant';
const copy = {
  en: { title: 'Order progress', historical: 'Unit details are unavailable for this historical order.', units: 'Fulfillment units', unit: 'Unit', gross: 'Original amount', discount: 'Discount', net: 'Net merchandise', tax: 'Item tax', packageCount: 'Packages', shipped: 'Units shipped', delivered: 'Units delivered', payment: 'Payment', refund: 'Refunds', promotion: 'Promotions', commission: 'Commission', settled: 'Completed', reserved: 'Reserved', remaining: 'Remaining', extension: 'Managed by an extension', noExtension: 'Not configured', WAITING_FUNDS: 'Waiting for funds', READY: 'Ready', IN_PROGRESS: 'In progress', UNKNOWN: 'Unknown result', DELIVERED: 'Delivered', FAILED: 'Failed', CANCELLED: 'Cancelled', RESERVED: 'Reserved', CONSUMED: 'Consumed', RELEASED: 'Released' },
  'zh-Hans': { title: '订单进度', historical: '此历史订单没有可用的履约单元明细。', units: '履约单元', unit: '单元', gross: '原始金额', discount: '折扣', net: '商品净额', tax: '商品税', packageCount: '包裹', shipped: '已发货单元', delivered: '已送达单元', payment: '支付', refund: '退款', promotion: '促销', commission: '佣金', settled: '已完成', reserved: '已预留', remaining: '剩余可退', extension: '由扩展管理', noExtension: '未配置', WAITING_FUNDS: '等待付款', READY: '就绪', IN_PROGRESS: '处理中', UNKNOWN: '结果未知', DELIVERED: '已送达', FAILED: '失败', CANCELLED: '已取消', RESERVED: '已预留', CONSUMED: '已核销', RELEASED: '已释放' },
  'zh-Hant': { title: '訂單進度', historical: '此歷史訂單沒有可用的履約單元明細。', units: '履約單元', unit: '單元', gross: '原始金額', discount: '折扣', net: '商品淨額', tax: '商品稅', packageCount: '包裹', shipped: '已出貨單元', delivered: '已送達單元', payment: '付款', refund: '退款', promotion: '促銷', commission: '佣金', settled: '已完成', reserved: '已保留', remaining: '剩餘可退', extension: '由擴充功能管理', noExtension: '未設定', WAITING_FUNDS: '等待付款', READY: '就緒', IN_PROGRESS: '處理中', UNKNOWN: '結果未知', DELIVERED: '已送達', FAILED: '失敗', CANCELLED: '已取消', RESERVED: '已保留', CONSUMED: '已核銷', RELEASED: '已釋放' },
} as const;
const attemptCopy = {
  en: { title: 'Payment attempts', resumable: 'Session available to resume', CREATING: 'Creating', PENDING: 'Pending', UNKNOWN: 'Unknown result', REQUIRES_REVIEW: 'Requires review', SUCCEEDED: 'Succeeded', FAILED: 'Failed', CANCELLED: 'Cancelled', EXPIRED: 'Expired' },
  'zh-Hans': { title: '支付尝试', resumable: '可恢复支付会话', CREATING: '创建中', PENDING: '待处理', UNKNOWN: '结果未知', REQUIRES_REVIEW: '待审核', SUCCEEDED: '成功', FAILED: '失败', CANCELLED: '已取消', EXPIRED: '已过期' },
  'zh-Hant': { title: '付款嘗試', resumable: '可恢復付款會話', CREATING: '建立中', PENDING: '待處理', UNKNOWN: '結果未知', REQUIRES_REVIEW: '待審核', SUCCEEDED: '成功', FAILED: '失敗', CANCELLED: '已取消', EXPIRED: '已過期' },
} as const;
const promotionCopy = {
  en: { title: 'Promotion allocations', ORDER: 'Order', ORDER_ITEM: 'Order line', FULFILLMENT_UNIT: 'Fulfillment unit' },
  'zh-Hans': { title: '促销分摊', ORDER: '整单', ORDER_ITEM: '订单行', FULFILLMENT_UNIT: '履约单元' },
  'zh-Hant': { title: '促銷分攤', ORDER: '整張訂單', ORDER_ITEM: '訂單列', FULFILLMENT_UNIT: '履約單元' },
} as const;

export function AdvancedOrderDetails({ projection, lines, locale, paymentLabel, showExecutionHistory }: {
  projection: AdvancedOrderProjection;
  lines: Pick<AdminOrderItemDTO, 'id' | 'skuCode' | 'productName' | 'variantName'>[];
  locale: string;
  paymentLabel: string;
  showExecutionHistory: boolean;
}) {
  const label = copy[locale as Locale] ?? copy.en;
  const attempts = attemptCopy[locale as Locale] ?? attemptCopy.en;
  const promotions = promotionCopy[locale as Locale] ?? promotionCopy.en;
  const { dimensions, currency } = projection;
  const money = (minor: string) => `${decimalRefund(minor, currency)} ${currency}`;
  const unitsById = new Map(projection.units.map(unit => [unit.unitId, unit]));
  const catalogByLine = new Map(lines.map(line => [line.id, line]));
  return <section aria-label={label.title} className="space-y-3 rounded-lg border border-border p-4">
    <h2 className="font-semibold">{label.title}</h2>
    <dl className="grid gap-3 text-sm sm:grid-cols-2">
      <div><dt>{label.payment}</dt><dd>{paymentLabel}</dd></div>
      <div><dt>{label.units}</dt><dd>{dimensions.fulfillment.total} · {Object.entries(dimensions.fulfillment.counts)
        .filter(([, count]) => count > 0)
        .map(([status, count]) => `${label[status as Unit['status']]} ${count}`).join(' · ')}</dd></div>
      <div><dt>{label.packageCount}</dt><dd>{dimensions.logistics.shipmentCount} · {label.shipped} {dimensions.logistics.shippedUnits} · {label.delivered} {dimensions.logistics.deliveredUnits}</dd></div>
      <div><dt>{label.refund}</dt><dd>{label.settled} {money(dimensions.refund.completedMinor)} · {label.reserved} {money(dimensions.refund.reservedMinor)} · {label.remaining} {money(dimensions.refund.refundableMinor)}</dd></div>
      <div><dt>{label.promotion}</dt><dd>{money(dimensions.promotion.discountMinor)}{dimensions.promotion.statuses.length > 0 && ` · ${dimensions.promotion.statuses.map(status => label[status]).join(' · ')}`}</dd></div>
      <div><dt>{label.commission}</dt><dd>{dimensions.commission.status === 'EXTENSION_OWNED' ? label.extension : label.noExtension}</dd></div>
    </dl>
    {!!dimensions.promotion.applications?.length && <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer font-medium">{promotions.title}</summary>
      <ul className="mt-2 divide-y divide-border text-sm">
        {dimensions.promotion.applications.map(application => <li key={application.promotionId} className="py-2">
          <p>{promotions[application.source.scope]} · {application.source.campaignRef} · {label[application.status]} · {money(application.discountMinor)}</p>
          <ul className="ml-3 text-muted-foreground">
            {application.selectedUnits.map(allocation => {
              const unit = unitsById.get(allocation.unitId);
              const line = catalogByLine.get(allocation.orderItemId);
              const identifier = unit?.orderItemId === allocation.orderItemId
                ? [line?.productName, line?.variantName, line?.skuCode, `${label.unit} ${unit.ordinal}`].filter(Boolean).join(' · ')
                : allocation.unitId;
              return <li key={allocation.unitId}>{identifier} · {label.discount} {money(allocation.amountMinor)}</li>;
            })}
          </ul>
        </li>)}
      </ul>
    </details>}
    {projection.paymentAttempts.length > 0 && <details className="rounded-md border border-border p-3">
      <summary className="cursor-pointer font-medium">{attempts.title} · {projection.paymentAttempts.length}</summary>
      <ul className="mt-2 space-y-2 text-sm">{projection.paymentAttempts.map(attempt => <li key={attempt.id}>
        #{attempt.attemptNumber} · {attempt.method} · {attempts[attempt.status as keyof typeof attempts] ?? attempt.status}
        {attempt.eligibleForResume && <> · {attempts.resumable}</>}
      </li>)}</ul>
    </details>}
    {projection.evidence === 'HISTORICAL' ? <p className="text-sm text-muted-foreground">{label.historical}</p> : projection.lines.map(line => {
      const units = line.unitIds.map(id => unitsById.get(id)).filter((unit): unit is Unit => unit?.orderItemId === line.orderItemId);
      if (!units.length) return null;
      const catalog = catalogByLine.get(line.orderItemId);
      const name = catalog ? [catalog.productName, catalog.variantName, catalog.skuCode].filter(Boolean).join(' · ') : line.variantId;
      return <details key={line.orderItemId} className="rounded-md border border-border p-3">
        <summary className="cursor-pointer font-medium">{name} · {label.units} {line.quantity}
          {Object.entries(line.counts).filter(([, count]) => count > 0).map(([status, count]) => ` · ${label[status as Unit['status']]} ${count}`)}</summary>
        <ul className="mt-2 divide-y divide-border">
          {[...units].sort((left, right) => left.ordinal - right.ordinal).map(unit => <li key={unit.unitId} className="py-3">
            <h3 className="text-sm font-medium">{label.unit} {unit.ordinal} · {label[unit.status]}</h3>
            <dl className="grid grid-cols-2 gap-2 py-1 text-sm sm:grid-cols-4">
              {([['gross', unit.grossMinor], ['discount', unit.discountMinor], ['net', unit.merchandiseNetMinor], ['tax', unit.itemTaxMinor]] as const).map(([key, value]) =>
                <div key={key}><dt className="text-muted-foreground">{label[key]}</dt><dd className="tabular-nums">{money(value)}</dd></div>)}
            </dl>
            {showExecutionHistory && <OrderExecutionHistory orderId={projection.orderId} unitId={unit.unitId} locale={locale} />}
          </li>)}
        </ul>
      </details>;
    })}
  </section>;
}
