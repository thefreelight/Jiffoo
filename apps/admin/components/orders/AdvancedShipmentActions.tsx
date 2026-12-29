'use client';

import { useRef, useState, type FormEvent } from 'react';
import { shipmentDispatchCommand } from 'shared/src/advanced-orders';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { sendShipmentAction, type ShipmentCommand } from '@/lib/advanced-order-api';

const messages = {
  en: { dispatch: 'Dispatch shipment', deliver: 'Mark shipment delivered', cancel: 'Cancel shipment', carrier: 'Carrier', tracking: 'Tracking number', back: 'Back', confirm: 'Confirm', invalid: 'Enter a carrier and tracking number.', failure: 'The shipment change could not be confirmed. Check the shipment status before trying again.', accepted: 'Shipment updated.', refresh: 'Refresh shipment status', PENDING: 'Pending', SHIPPED: 'Shipped', DELIVERED: 'Delivered', CANCELLED: 'Cancelled', FAILED: 'Failed' },
  'zh-Hans': { dispatch: '确认发货', deliver: '标记包裹已送达', cancel: '取消发货单', carrier: '承运商', tracking: '物流单号', back: '返回', confirm: '确认', invalid: '请输入承运商和物流单号。', failure: '无法确认发货单是否已更新。请先核对状态，再重试。', accepted: '发货单已更新。', refresh: '刷新发货单状态', PENDING: '待发货', SHIPPED: '已发货', DELIVERED: '已送达', CANCELLED: '已取消', FAILED: '失败' },
  'zh-Hant': { dispatch: '確認出貨', deliver: '標記包裹已送達', cancel: '取消出貨單', carrier: '承運商', tracking: '物流單號', back: '返回', confirm: '確認', invalid: '請輸入承運商和物流單號。', failure: '無法確認出貨單是否已更新。請先核對狀態，再重試。', accepted: '出貨單已更新。', refresh: '重新整理出貨單狀態', PENDING: '待出貨', SHIPPED: '已出貨', DELIVERED: '已送達', CANCELLED: '已取消', FAILED: '失敗' },
} as const;

export function AdvancedShipmentActions({ orderId, shipment, locale, funded, refresh }: {
  orderId: string;
  shipment: { id: string; status: string };
  locale: string;
  funded: boolean;
  refresh(): Promise<boolean>;
}) {
  const copy = messages[locale as keyof typeof messages] ?? messages.en;
  const active = useRef(false);
  const [pending, setPending] = useState(false);
  const [selected, setSelected] = useState<ShipmentCommand['action']>();
  const [result, setResult] = useState<'invalid' | 'failure' | 'accepted'>();
  const actions: ShipmentCommand['action'][] = !funded ? [] : shipment.status === 'PENDING' ? ['dispatch', 'cancel'] : shipment.status === 'SHIPPED' ? ['deliver'] : [];
  const state = shipment.status as 'PENDING' | 'SHIPPED' | 'DELIVERED' | 'CANCELLED' | 'FAILED';

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !actions.includes(selected) || active.current || result === 'failure' || result === 'accepted') return;
    let command: ShipmentCommand;
    if (selected === 'dispatch') {
      const data = new FormData(event.currentTarget);
      const parsed = shipmentDispatchCommand.safeParse({ carrier: data.get('carrier'), trackingNumber: data.get('tracking') });
      if (!parsed.success) { setResult('invalid'); return; }
      command = { action: selected, ...parsed.data };
    } else command = { action: selected };
    active.current = true;
    setPending(true);
    try {
      await sendShipmentAction(orderId, shipment.id, command);
      setSelected(undefined);
      setResult(await refresh() ? undefined : 'accepted');
    } catch {
      setResult('failure');
    } finally {
      active.current = false;
      setPending(false);
    }
  }

  async function reload() {
    if (active.current) return;
    active.current = true;
    setPending(true);
    try {
      if (await refresh()) { setSelected(undefined); setResult(undefined); }
    } finally { active.current = false; setPending(false); }
  }

  return <div className="basis-full space-y-2">
    <p>{copy[state] ?? shipment.status}</p>
    {result && <p role={result === 'accepted' ? 'status' : 'alert'}>{copy[result]}</p>}
    {result === 'failure' || result === 'accepted' ? <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => void reload()}>{copy.refresh}</Button>
      : selected && actions.includes(selected) ? <form onSubmit={submit} aria-label={copy[selected]} className="space-y-2">
        {selected === 'dispatch' && <div className="grid gap-2 sm:grid-cols-2">
          <label>{copy.carrier}<Input name="carrier" required maxLength={128} disabled={pending} /></label>
          <label>{copy.tracking}<Input name="tracking" required maxLength={255} disabled={pending} /></label>
        </div>}
        <div className="flex gap-2"><Button type="submit" size="sm" disabled={pending}>{copy.confirm} · {copy[selected]}</Button>
          <Button type="button" variant="outline" size="sm" disabled={pending} onClick={() => { setSelected(undefined); setResult(undefined); }}>{copy.back}</Button></div>
      </form> : <div className="flex flex-wrap gap-2">{actions.map(action => <Button key={action} type="button" variant="outline" size="sm" onClick={() => { setSelected(action); setResult(undefined); }}>{copy[action]}</Button>)}</div>}
  </div>;
}
