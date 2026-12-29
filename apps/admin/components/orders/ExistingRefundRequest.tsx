'use client';

import { useQuery } from '@tanstack/react-query';
import { ordersApi } from '@/lib/api';
import { decimalRefund, type RefundRequest } from '@/lib/refund-contract';

const labels = {
  en: { title: 'Provider refund request', check: 'Refresh refund request', error: 'The original request could not be read.', QUEUED: 'Queued', SUBMITTING: 'Submitting', PENDING: 'Pending', UNKNOWN: 'Unknown result', SUCCEEDED: 'Completed', FAILED: 'Failed', CANCELLED: 'Cancelled' },
  'zh-Hans': { title: '支付渠道退款申请', check: '刷新原退款申请', error: '无法读取原退款申请。', QUEUED: '排队中', SUBMITTING: '提交中', PENDING: '处理中', UNKNOWN: '结果未知', SUCCEEDED: '已完成', FAILED: '失败', CANCELLED: '已取消' },
  'zh-Hant': { title: '付款渠道退款申請', check: '重新整理原退款申請', error: '無法讀取原退款申請。', QUEUED: '排隊中', SUBMITTING: '提交中', PENDING: '處理中', UNKNOWN: '結果未知', SUCCEEDED: '已完成', FAILED: '失敗', CANCELLED: '已取消' },
} as const;

export function ExistingRefundRequest({ orderId, requestId, initialStatus, amount, currency, locale, onRead }: {
  orderId: string; requestId: string; initialStatus: RefundRequest['status']; amount: string; currency: string;
  locale: string; onRead(): void;
}) {
  const copy = labels[locale as keyof typeof labels] ?? labels.en;
  const request = useQuery({
    queryKey: ['existing-refund-request', orderId, requestId], enabled: false, retry: false,
    queryFn: async () => {
      const result = await ordersApi.providerRefundRequest(orderId, requestId);
      if (result.request.id !== requestId) throw new Error('Unexpected refund request identity');
      return result.request;
    },
  });
  const terminal = ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(initialStatus);
  const status = terminal ? initialStatus : request.data?.status ?? initialStatus;
  return <div className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3 text-sm">
    <p aria-live="polite">{copy.title} · {decimalRefund(amount, currency)} {currency} · {copy[status]}</p>
    {!['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(status) && <button type="button" className="underline"
      disabled={request.isFetching} onClick={async () => { if ((await request.refetch({ cancelRefetch: false })).isSuccess) onRead(); }}>{copy.check}</button>}
    {request.error && <p role="alert">{copy.error}</p>}
  </div>;
}
