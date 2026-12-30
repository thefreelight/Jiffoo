'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import { ordersApi } from '@/lib/api';
import { useLocale } from 'shared/src/i18n/react';
import { decimalRefund, minorRefund } from '@/lib/refund-contract';
import { RefundProjection, type RefundPort } from './RefundProjection';
import { queryKeys } from '@/lib/hooks/use-api';
import { orderRefundBalancesKey } from '@/lib/order-query-keys';

const labels = {
  en: { title: 'Refunds', completed: 'Completed', pending: 'Reserved / pending', remaining: 'Remaining refundable', offline: 'Record offline refund', provider: 'Request provider refund', reference: 'Receipt or reference', referenceNamespace: 'Reference namespace', amount: 'Amount', reason: 'Reason', submit: 'Record refund', unknown: 'Result unknown. Check the original request before starting another.', check: 'Check original request', failed: 'Refund could not be recorded. Check the amount and reference.', accepted: 'Refund recorded', cancelled: 'Cancelled', load: 'Loading refunds', unavailable: 'Refund balances could not be loaded.' },
  'zh-Hans': { title: '退款', completed: '已完成', pending: '在途／已预留', remaining: '剩余可退', offline: '登记线下退款', provider: '申请渠道退款', reference: '凭证编号', referenceNamespace: '凭证命名空间', amount: '金额', reason: '原因', submit: '登记退款', unknown: '结果未知。请先核对原请求。', check: '核对原请求', failed: '未能登记退款，请核对金额和凭证。', accepted: '已登记退款', cancelled: '已取消', load: '正在读取退款', unavailable: '无法读取退款余额。' },
  'zh-Hant': { title: '退款', completed: '已完成', pending: '處理中／已保留', remaining: '剩餘可退', offline: '登記線下退款', provider: '申請渠道退款', reference: '憑證編號', referenceNamespace: '憑證命名空間', amount: '金額', reason: '原因', submit: '登記退款', unknown: '結果未知。請先核對原請求。', check: '核對原請求', failed: '無法登記退款，請核對金額和憑證。', accepted: '已登記退款', cancelled: '已取消', load: '正在讀取退款', unavailable: '無法讀取退款餘額。' },
};

export function OrderRefundsPanel({ id, onRefresh, correctionsOnly = false }: { id: string; onRefresh(): void; correctionsOnly?: boolean }) {
  const locale = useLocale();
  const providerRequests = useRef(new Map<string, string>());
  const queries = useQueryClient();
  const copy = labels[locale as keyof typeof labels] ?? labels.en;
  const query = useQuery({ queryKey: orderRefundBalancesKey(id), queryFn: () => ordersApi.refundBalances(id) });
  if (query.isLoading) return <p role="status">{copy.load}</p>;
  if (query.error) return <p role="alert">{copy.unavailable}</p>;
  const captures = (query.data?.captures ?? []).filter(capture => !correctionsOnly || capture.refundRequired);
  if (!captures.length) return null;
  async function perform({ channel, input, key }: Parameters<RefundPort['submit']>[0], recover: boolean): ReturnType<RefundPort['submit']> {
    const amount = minorRefund(input.amount, input.currency);
    const capture = captures.find(item => item.captureId === input.captureId && item.currency === input.currency);
    if (!amount || (!recover && !capture)) return { kind: 'failed' };
    try {
      if (channel === 'provider') {
        if (!recover && (capture?.refundRequired || capture?.canRequestProviderRefund !== true)) return { kind: 'failed' };
        const requestId = providerRequests.current.get(key);
        const result = requestId
          ? await ordersApi.providerRefundRequest(id, requestId)
          : await ordersApi.requestProviderRefund(id, { captureId: input.captureId, currency: input.currency, amount, reason: input.reason || undefined }, key);
        if (!result?.request) return { kind: 'unknown' };
        providerRequests.current.set(key, result.request.id);
        const status = result.request.status;
        return { kind: status === 'SUCCEEDED' ? 'accepted' : status === 'FAILED' || status === 'CANCELLED' ? 'failed' : status === 'UNKNOWN' ? 'unknown' : 'pending' };
      }
      if (!input.reference || !input.referenceNamespace) return { kind: 'failed' };
      await ordersApi.recordCaptureRefund(id, { captureId: input.captureId, amount, currency: input.currency,
        reason: input.reason || undefined, reference: input.reference, referenceNamespace: input.referenceNamespace }, key);
      return { kind: 'accepted' };
    } catch (err) {
      const status = (err as { status?: number }).status;
      return { kind: status && status >= 400 && status < 500 && ![408, 409, 429].includes(status) ? 'failed' : 'unknown' };
    }
  }
  const correction = ({ en: 'Additional or late payment', 'zh-Hans': '额外或迟到的收款', 'zh-Hant': '額外或遲到的收款' })[locale as keyof typeof labels] ?? 'Additional or late payment';
  return <RefundProjection captures={captures.map(capture => ({
    id: capture.captureId, label: capture.refundRequired ? `${correction} · ${capture.captureId}` : capture.captureId, currency: capture.currency,
    completed: decimalRefund(capture.refundedAmount, capture.currency),
    pending: decimalRefund(capture.pendingRefundAmount, capture.currency),
    remaining: decimalRefund(capture.remainingRefundableAmount, capture.currency),
    enabledActions: /^[0-9]*[1-9][0-9]*$/.test(capture.remainingRefundableAmount)
      ? (capture.canRequestProviderRefund === true && !capture.refundRequired ? ['offline', 'provider'] : ['offline']) : [],
    entries: capture.refunds.map(refund => ({ id: refund.id, amount: decimalRefund(refund.amount, refund.currency),
      reference: refund.reference ?? undefined, label: copy[refund.status.toLowerCase() as 'completed' | 'pending' | 'failed' | 'cancelled'] })),
  }))} port={{ submit: attempt => perform(attempt, false), recover: attempt => perform(attempt, true) }} copy={copy} onRefresh={() => {
    void query.refetch();
    void queries.invalidateQueries({ queryKey: queryKeys.orders });
    void queries.invalidateQueries({ queryKey: queryKeys.orderStats });
    void queries.invalidateQueries({ queryKey: queryKeys.adminDashboard });
    onRefresh();
  }} />;
}
