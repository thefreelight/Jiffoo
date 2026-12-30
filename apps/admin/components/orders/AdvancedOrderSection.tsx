'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AdminOrderDetailDTO } from 'shared';
import { isAdminApiError, ordersApi } from '@/lib/api';
import { orderExecutionHistoryKey, sendAdvancedOfflineRefund, sendAdvancedProviderRefund, sendFulfillmentAction, type useAdvancedOrder } from '@/lib/advanced-order-api';
import { queryKeys } from '@/lib/hooks/use-api';
import { orderRefundBalancesKey } from '@/lib/order-query-keys';
import { AdvancedFulfillmentActions, type AdvancedFulfillmentPort } from './AdvancedFulfillmentActions';
import { AdvancedOrderDetails } from './AdvancedOrderDetails';
import { AdvancedRefundForm, type AdvancedRefundPort } from './AdvancedRefundForm';
import { OrderRefundsPanel } from './OrderRefundsPanel';
import { ExistingRefundRequest } from './ExistingRefundRequest';

const copy = {
  en: { error: 'Advanced order details could not be loaded.', retry: 'Retry reading order', loading: 'Loading order progress…' },
  'zh-Hans': { error: '无法读取高级订单明细。', retry: '重新读取订单', loading: '正在读取订单进度…' },
  'zh-Hant': { error: '無法讀取進階訂單明細。', retry: '重新讀取訂單', loading: '正在讀取訂單進度…' },
} as const;

function rejected(error: unknown) {
  return isAdminApiError(error) && error.status >= 400 && error.status < 500 && ![408, 409, 429].includes(error.status);
}

export function AdvancedOrderSection({ order, locale, paymentLabel, onRefresh, advanced }: {
  order: AdminOrderDetailDTO; locale: string; paymentLabel: string; onRefresh(): void;
  advanced: ReturnType<typeof useAdvancedOrder>;
}) {
  const id = order.id;
  const labels = copy[locale as keyof typeof copy] ?? copy.en;
  const client = useQueryClient();
  const projection = advanced.data;
  const unitLevel = projection?.evidence === 'UNIT_LEVEL';
  const balances = useQuery({ queryKey: orderRefundBalancesKey(id), queryFn: () => ordersApi.refundBalances(id), enabled: unitLevel });
  const capture = balances.data?.captures.find(capture => capture.captureId === projection?.dimensions.payment.acceptedCaptureId && !capture.refundRequired);
  const refresh = () => {
    void advanced.refetch();
    void client.invalidateQueries({ queryKey: orderRefundBalancesKey(id) });
    void client.invalidateQueries({ queryKey: orderExecutionHistoryKey(id) });
    void client.invalidateQueries({ queryKey: queryKeys.orders });
    void client.invalidateQueries({ queryKey: queryKeys.orderStats });
    void client.invalidateQueries({ queryKey: queryKeys.adminDashboard });
    onRefresh();
  };
  if (advanced.isLoading) return <p role="status">{labels.loading}</p>;
  if (!projection) return <div role="alert">{labels.error} <button type="button" onClick={() => void advanced.refetch()}>{labels.retry}</button></div>;
  const units = Object.fromEntries(projection.units.map(unit => {
    const line = order.items.find(item => item.id === unit.orderItemId);
    return [unit.unitId, `${line?.productName ?? line?.skuCode ?? unit.orderItemId} #${unit.ordinal}`];
  }));
  const fulfill: AdvancedFulfillmentPort['submit'] = async attempt => {
    try {
      await sendFulfillmentAction(id, attempt);
      return 'accepted';
    } catch (error) { return rejected(error) ? 'rejected' : 'unknown'; }
  };
  const refund: AdvancedRefundPort['recover'] = async (attempt, requestId) => {
    try {
      const result = await sendAdvancedProviderRefund(id, projection.currency, attempt.command, attempt.key, requestId);
      if (!result?.request?.id) return { outcome: 'unknown' };
      const status = result.request.status;
      const outcome = status === 'SUCCEEDED' ? 'completed' : status === 'FAILED' || status === 'CANCELLED' ? 'failed'
        : status === 'UNKNOWN' ? 'unknown' : 'pending';
      return { outcome, requestId: result.request.id };
    } catch (error) { return { outcome: requestId ? 'unknown' : rejected(error) ? 'failed' : 'unknown' }; }
  };
  const recordOfflineRefund = async (attempt: Parameters<AdvancedRefundPort['submit']>[0], recover: boolean): ReturnType<AdvancedRefundPort['submit']> => {
    if (!attempt.offline) return { outcome: 'failed' };
    try {
      await sendAdvancedOfflineRefund(id, projection.currency, attempt.command, attempt.key, attempt.offline);
      return { outcome: 'completed' };
    } catch (error) { return { outcome: !recover && rejected(error) ? 'failed' : 'unknown' }; }
  };
  return <div className="space-y-4">
    <AdvancedOrderDetails projection={projection} lines={order.items} locale={locale} paymentLabel={paymentLabel} showExecutionHistory={unitLevel} />
    {unitLevel && <AdvancedFulfillmentActions projection={projection} unitNames={units} locale={locale}
      allowed={['start', 'retry', 'allocateShipment']} port={{ submit: fulfill, recover: fulfill }} onChanged={refresh} />}
    {unitLevel && capture && <AdvancedRefundForm projection={projection} captureId={capture.captureId} unitNames={units}
      fullRemainingMinor={capture.remainingRefundableAmount} allowPartial={capture.canRequestProviderRefund === true}
      allowFull={capture.canRequestProviderRefund === true} locale={locale} port={{ submit: refund, recover: refund }}
      offlinePort={{ submit: attempt => recordOfflineRefund(attempt, false), recover: attempt => recordOfflineRefund(attempt, true) }} onChanged={refresh} />}
    {unitLevel && capture?.refunds.map(row => row.providerRequestId && row.providerRequestStatus &&
      <ExistingRefundRequest key={row.id} orderId={id} requestId={row.providerRequestId} initialStatus={row.providerRequestStatus}
        amount={row.amount} currency={row.currency} locale={locale} onRead={refresh} />)}
    <OrderRefundsPanel id={id} onRefresh={onRefresh} correctionsOnly={unitLevel} />
  </div>;
}
