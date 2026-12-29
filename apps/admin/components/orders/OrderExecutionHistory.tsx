'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { formatStoreTimestamp } from 'shared/store-time';
import { orderExecutionHistoryKey, readExecutionHistory } from '@/lib/advanced-order-api';
import { useStoreDate } from '@/lib/store-time';

const copy = {
  en: { history: 'Execution history', loading: 'Loading history…', error: 'Execution history could not be loaded.', retry: 'Retry reading history', empty: 'No executions recorded.', opened: 'Started', closed: 'Finalized', received: 'Received', revision: 'Revision', observed: 'Observed', observations: 'Observations', PROVIDER: 'Provider', SHIPMENT: 'Shipment', MANUAL: 'Manual' },
  'zh-Hans': { history: '执行历史', loading: '正在读取历史…', error: '无法读取执行历史。', retry: '重新读取历史', empty: '暂无执行记录。', opened: '开始', closed: '结束', received: '收到', revision: '版本', observed: '观察时间', observations: '观察记录', PROVIDER: '供应商', SHIPMENT: '发货单', MANUAL: '人工' },
  'zh-Hant': { history: '執行記錄', loading: '正在讀取記錄…', error: '無法讀取執行記錄。', retry: '重新讀取記錄', empty: '暫無執行記錄。', opened: '開始', closed: '結束', received: '收到', revision: '版本', observed: '觀察時間', observations: '觀察記錄', PROVIDER: '供應商', SHIPMENT: '出貨單', MANUAL: '人工' },
} as const;

export function OrderExecutionHistory({ orderId, unitId, locale }: { orderId: string; unitId: string; locale: string }) {
  const [open, setOpen] = useState(false);
  const label = copy[locale as keyof typeof copy] ?? copy.en;
  const { timezone } = useStoreDate();
  const history = useQuery({
    queryKey: [...orderExecutionHistoryKey(orderId), unitId], enabled: open, retry: false,
    queryFn: ({ signal }) => readExecutionHistory(orderId, unitId, signal),
  });
  const date = (value: string) => <time dateTime={value}>{formatStoreTimestamp(value, timezone)}</time>;
  return <details className="mt-2 text-sm" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer">{label.history}</summary>
    {open && (history.isLoading ? <p role="status">{label.loading}</p> : history.error ? <p role="alert">
      {label.error} <button type="button" className="underline" onClick={() => void history.refetch()}>{label.retry}</button>
    </p> : history.data?.executions.length ? <ol className="space-y-2 py-2">
      {history.data.executions.map(execution => <li key={execution.id}>
        <p>#{execution.sequence} · {label[execution.owner]} · {execution.status}</p>
        <p className="text-muted-foreground">{label.opened} {date(execution.createdAt)}{execution.finalizedAt && <> · {label.closed} {date(execution.finalizedAt)}</>}</p>
        {execution.observations.length > 0 && <ul aria-label={label.observations} className="ml-3 space-y-1">
          {execution.observations.map(observation => <li key={observation.id}>{observation.outcome && <>{observation.outcome} · </>}{observation.disposition}
            {' · '}{label.received} {date(observation.receivedAt)}{observation.observedAt && <> · {label.observed} {date(observation.observedAt)}</>}
            {observation.sourceRevision !== null && <> · {label.revision} {observation.sourceRevision}</>}
          </li>)}
        </ul>}
      </li>)}
    </ol> : <p>{label.empty}</p>)}
  </details>;
}
