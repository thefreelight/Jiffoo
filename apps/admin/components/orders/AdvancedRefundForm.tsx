'use client';

import { useRef, useState, type FormEvent } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { orderRefundCommand, type AdvancedOrderProjection, type OrderRefundCommand } from 'shared/src/advanced-orders';
import { decimalRefund, minorRefund } from '@/lib/refund-contract';
import { authIdentityRevision, useAuthStore } from '@/lib/store';

type Allocation = Extract<OrderRefundCommand, { mode: 'PARTIAL' }>['allocations'][number];
type Attempt = Readonly<{ key: string; command: OrderRefundCommand }>;
type Outcome = 'completed' | 'pending' | 'unknown' | 'failed';
type AttemptState = { attempt: Attempt; outcome: Outcome | 'submitting'; requestId?: string };
type TargetAllocation = { [K in Allocation['kind']]: Omit<Extract<Allocation, { kind: K }>, 'amountMinor'> }[Allocation['kind']];
type Target = Readonly<{ allocation: TargetAllocation; key: string; label: string; balance: string }>;
const zero = BigInt(0);

export type AdvancedRefundPort = {
  submit(attempt: Attempt): Promise<{ outcome: Outcome; requestId?: string }>;
  recover(attempt: Attempt, requestId?: string): Promise<{ outcome: Outcome; requestId?: string }>;
};

export const refundCopy = {
  en: { title: 'Merchandise refund', mode: 'Refund mode', partial: 'Partial refund', full: 'Full remaining refund', merchandise: 'Merchandise', tax: 'Item tax', shipping: 'Shipping', shippingTax: 'Shipping tax', remaining: 'Remaining refundable', fullTotal: 'Core confirmed remaining amount', fullUnavailable: 'The remaining amount has not been confirmed.', reason: 'Reason', submit: 'Request refund', recover: 'Check original request', invalid: 'Enter a positive amount within the displayed limits.', completed: 'Refund completed.', pending: 'Refund pending.', unknown: 'Result unknown. Check the original request.', failed: 'Refund request failed.' },
  'zh-Hans': { title: '商品退款', mode: '退款模式', partial: '部分退款', full: '全额剩余退款', merchandise: '商品金额', tax: '商品税', shipping: '运费', shippingTax: '运费税', remaining: '剩余可退', fullTotal: 'Core 已确认的剩余金额', fullUnavailable: '剩余金额尚未确认。', reason: '原因', submit: '申请退款', recover: '核对原申请', invalid: '请在所示限额内输入大于零的金额。', completed: '退款已完成。', pending: '退款处理中。', unknown: '结果未知，请先核对原申请。', failed: '退款申请失败。' },
  'zh-Hant': { title: '商品退款', mode: '退款模式', partial: '部分退款', full: '全額剩餘退款', merchandise: '商品金額', tax: '商品稅', shipping: '運費', shippingTax: '運費稅', remaining: '剩餘可退', fullTotal: 'Core 已確認的剩餘金額', fullUnavailable: '剩餘金額尚未確認。', reason: '原因', submit: '申請退款', recover: '核對原申請', invalid: '請在所示限額內輸入大於零的金額。', completed: '退款已完成。', pending: '退款處理中。', unknown: '結果未知，請先核對原申請。', failed: '退款申請失敗。' },
} as const;
type Locale = keyof typeof refundCopy;

export function AdvancedRefundForm({ projection, captureId, unitNames, fullRemainingMinor, allowPartial, allowFull,
  locale, port, onChanged }: {
  projection: AdvancedOrderProjection;
  captureId: string;
  unitNames: Readonly<Record<string, string>>;
  fullRemainingMinor: string | null;
  allowPartial: boolean;
  allowFull: boolean;
  locale: string;
  port: AdvancedRefundPort;
  onChanged?: () => void;
}) {
  const copy = refundCopy[locale as Locale] ?? refundCopy.en;
  const [mode, setMode] = useState<'PARTIAL' | 'FULL'>(allowPartial ? 'PARTIAL' : 'FULL');
  const client = useQueryClient();
  const actor = useAuthStore(current => current.user?.id);
  const revision = authIdentityRevision();
  const attemptKey = ['advanced-refund-attempt', actor, revision, projection.orderId, captureId] as const;
  const { data: state } = useQuery<AttemptState>({ queryKey: attemptKey, queryFn: skipToken, gcTime: 30 * 60 * 1000 });
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const unresolved = state?.outcome === 'pending' || state?.outcome === 'unknown' || state?.outcome === 'submitting';
  const targets: Target[] = [];
  const money = (minor: string) => `${decimalRefund(minor, projection.currency)} ${projection.currency}`;
  if (projection.evidence === 'UNIT_LEVEL') {
    for (const unit of projection.units) {
      const name = unitNames[unit.unitId] ?? unit.unitId;
      const ref = { unitId: unit.unitId, orderItemId: unit.orderItemId };
      if (BigInt(unit.refundableMerchandiseMinor) > zero) targets.push({
        key: `net:${unit.unitId}`, label: `${name} · ${copy.merchandise}`,
        allocation: { kind: 'ITEM_MERCHANDISE', ...ref }, balance: unit.refundableMerchandiseMinor,
      });
      if (BigInt(unit.refundableItemTaxMinor) > zero) targets.push({
        key: `tax:${unit.unitId}`, label: `${name} · ${copy.tax}`,
        allocation: { kind: 'ITEM_TAX', ...ref }, balance: unit.refundableItemTaxMinor,
      });
    }
  }
  const { refundableShippingMinor, refundableShippingTaxMinor } = projection.dimensions.refund;
  if (refundableShippingMinor && BigInt(refundableShippingMinor) > zero) targets.push({
    key: 'shipping', label: copy.shipping, allocation: { kind: 'SHIPPING' }, balance: refundableShippingMinor,
  });
  if (refundableShippingTaxMinor && BigInt(refundableShippingTaxMinor) > zero) targets.push({
    key: 'shippingTax', label: copy.shippingTax, allocation: { kind: 'SHIPPING_TAX' }, balance: refundableShippingTaxMinor,
  });
  const fullAvailable = allowFull && fullRemainingMinor !== null && BigInt(fullRemainingMinor) > zero;
  if (!unresolved && (projection.dimensions.payment.acceptedCaptureId !== captureId || (!allowPartial && !allowFull))) return null;

  async function send(attempt: Attempt, recover: boolean) {
    const current = client.getQueryData<AttemptState>(attemptKey);
    if (active.current || current?.outcome === 'submitting' || (!recover && (current?.outcome === 'pending' || current?.outcome === 'unknown'))) return;
    active.current = true;
    setBusy(true);
    const requestId = recover && current?.attempt.key === attempt.key ? current.requestId : undefined;
    client.setQueryData<AttemptState>(attemptKey, { attempt, outcome: 'submitting', requestId });
    try {
      const { outcome, requestId: returnedId } = await (recover ? port.recover(attempt, requestId) : port.submit(attempt));
      if (authIdentityRevision() !== revision) return;
      client.setQueryData<AttemptState>(attemptKey, { attempt, outcome, requestId: returnedId ?? requestId });
      if (outcome === 'completed' || outcome === 'pending') onChanged?.();
    } catch {
      if (authIdentityRevision() === revision) client.setQueryData<AttemptState>(attemptKey, { attempt, outcome: 'unknown', requestId });
    } finally {
      active.current = false;
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active.current || unresolved) return;
    setInvalid(false);
    const values = new FormData(event.currentTarget);
    const reason = String(values.get('reason') ?? '').trim() || undefined;
    let command: unknown;
    if (mode === 'FULL') {
      if (!fullAvailable) return;
      command = { mode, captureId, reason };
    } else {
      if (!allowPartial) return;
      const allocations: Allocation[] = [];
      for (const target of targets) {
        const raw = String(values.get(target.key) ?? '').trim();
        if (!raw) continue;
        const amountMinor = minorRefund(raw, projection.currency);
        if (!amountMinor || BigInt(amountMinor) > BigInt(target.balance)) {
          setInvalid(true);
          return;
        }
        allocations.push({ ...target.allocation, amountMinor });
      }
      const total = allocations.reduce((amount, line) => amount + BigInt(line.amountMinor), zero);
      if (allocations.length > 100 || (fullRemainingMinor !== null && total > BigInt(fullRemainingMinor))) {
        setInvalid(true);
        return;
      }
      command = { mode, captureId, allocations, reason };
    }
    const parsed = orderRefundCommand.safeParse(command);
    if (!parsed.success) { setInvalid(true); return; }
    void send({ key: crypto.randomUUID(), command: parsed.data }, false);
  }

  return <section aria-label={copy.title} className="space-y-3">
    <h3 className="font-semibold">{copy.title}</h3>
    {state && <p role={state.outcome === 'unknown' || state.outcome === 'failed' ? 'alert' : 'status'}>{copy[state.outcome === 'submitting' ? 'pending' : state.outcome]}</p>}
    {unresolved && state ? <button type="button" disabled={busy || state.outcome === 'submitting'} onClick={() => void send(state.attempt, true)}>{copy.recover}</button>
      : <form onSubmit={submit}>
        <fieldset disabled={busy} className="space-y-3">
          <label>{copy.mode} <select value={mode} onChange={event => { setMode(event.target.value === 'FULL' ? 'FULL' : 'PARTIAL'); setInvalid(false); }}>
            {allowPartial && <option value="PARTIAL">{copy.partial}</option>}
            {allowFull && <option value="FULL">{copy.full}</option>}
          </select></label>
          {mode === 'PARTIAL' ? <div className="grid gap-2">{targets.map(target => <label key={target.key}>
            {target.label} · {copy.remaining} {money(target.balance)} <input name={target.key} inputMode="decimal" />
          </label>)}</div>
            : <p>{fullAvailable && fullRemainingMinor !== null ? `${copy.fullTotal}: ${money(fullRemainingMinor)}` : copy.fullUnavailable}</p>}
          <label>{copy.reason} <input name="reason" maxLength={500} /></label>
          <button type="submit" disabled={mode === 'FULL' ? !fullAvailable : !allowPartial || !targets.length}>{copy.submit}</button>
        </fieldset>
      </form>}
    {invalid && <p role="alert">{copy.invalid}</p>}
  </section>;
}
