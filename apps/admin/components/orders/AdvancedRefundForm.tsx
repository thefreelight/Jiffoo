'use client';

import { useRef, useState, type FormEvent } from 'react';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import { orderRefundCommand, type AdvancedOrderProjection, type OrderRefundCommand } from 'shared/src/advanced-orders';
import { decimalRefund, minorRefund } from '@/lib/refund-contract';
import { authIdentityRevision, useAuthStore } from '@/lib/store';

type Allocation = Extract<OrderRefundCommand, { mode: 'PARTIAL' }>['allocations'][number];
type OfflineEvidence = Readonly<{ reference: string; referenceNamespace: string }>;
type Attempt = Readonly<{ key: string; command: OrderRefundCommand; offline?: OfflineEvidence }>;
type RefundMethod = 'provider' | 'offline';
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

const methodCopy = {
  en: { label: 'Refund method', provider: 'Provider-executed refund', offline: 'Record offline refund', providerNotice: 'The payment provider executes this refund.', offlineNotice: 'Record a refund already performed outside Jiffoo. This does not move money.', reference: 'Refund reference', namespace: 'Reference namespace', invalid: 'Enter a refund reference and a valid reference namespace.', completed: 'Offline refund recorded.', pending: 'Recording refund.', failed: 'Offline refund could not be recorded.' },
  'zh-Hans': { label: '退款方式', provider: '由支付渠道执行退款', offline: '登记线下退款', providerNotice: '此退款由支付渠道执行。', offlineNotice: '登记已在 Jiffoo 外完成的退款。此操作不会划转资金。', reference: '退款凭证', namespace: '凭证命名空间', invalid: '请输入退款凭证和有效的凭证命名空间。', completed: '已登记线下退款。', pending: '正在登记退款。', failed: '未能登记线下退款。' },
  'zh-Hant': { label: '退款方式', provider: '由支付渠道執行退款', offline: '登記線下退款', providerNotice: '此退款由支付渠道執行。', offlineNotice: '登記已在 Jiffoo 外完成的退款。此操作不會劃轉資金。', reference: '退款憑證', namespace: '憑證命名空間', invalid: '請輸入退款憑證及有效的憑證命名空間。', completed: '已登記線下退款。', pending: '正在登記退款。', failed: '未能登記線下退款。' },
} as const;

export function AdvancedRefundForm({ projection, captureId, unitNames, fullRemainingMinor, allowPartial, allowFull,
  locale, port, offlinePort, onChanged }: {
  projection: AdvancedOrderProjection;
  captureId: string;
  unitNames: Readonly<Record<string, string>>;
  fullRemainingMinor: string | null;
  allowPartial: boolean;
  allowFull: boolean;
  locale: string;
  port: AdvancedRefundPort;
  offlinePort?: AdvancedRefundPort;
  onChanged?: () => void;
}) {
  const copy = refundCopy[locale as Locale] ?? refundCopy.en;
  const methods = methodCopy[locale as Locale] ?? methodCopy.en;
  const [chosenMethod, setMethod] = useState<RefundMethod>();
  const [chosenMode, setMode] = useState<'PARTIAL' | 'FULL'>();
  const client = useQueryClient();
  const actor = useAuthStore(current => current.user?.id);
  const revision = authIdentityRevision();
  const attemptKey = ['advanced-refund-attempt', actor, revision, projection.orderId, captureId] as const;
  const { data: state } = useQuery<AttemptState>({ queryKey: attemptKey, queryFn: skipToken, gcTime: 30 * 60 * 1000 });
  const [invalid, setInvalid] = useState<'amount' | 'evidence'>();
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
  const canSubmit = projection.evidence === 'UNIT_LEVEL' && projection.dimensions.payment.acceptedCaptureId === captureId
    && fullRemainingMinor !== null && BigInt(fullRemainingMinor) > zero;
  const providerAvailable = canSubmit && (allowFull || (allowPartial && targets.length > 0));
  const offlineAvailable = canSubmit && !!offlinePort;
  const method = chosenMethod === 'offline' && offlineAvailable ? 'offline'
    : providerAvailable ? 'provider' : offlineAvailable ? 'offline' : undefined;
  const partialAvailable = !!method && targets.length > 0 && (method === 'offline' || allowPartial);
  const fullAvailable = !!method && (method === 'offline' || allowFull);
  const mode = chosenMode === 'FULL' && fullAvailable ? 'FULL' : partialAvailable ? 'PARTIAL' : 'FULL';
  if (!state && !method) return null;

  async function send(attempt: Attempt, recover: boolean) {
    const current = client.getQueryData<AttemptState>(attemptKey);
    const transport = attempt.offline ? offlinePort : port;
    if (!transport || active.current || current?.outcome === 'submitting') return;
    if (recover ? current?.attempt.key !== attempt.key : current?.outcome === 'pending' || current?.outcome === 'unknown') return;
    active.current = true;
    setBusy(true);
    const requestId = recover && current?.attempt.key === attempt.key ? current.requestId : undefined;
    client.setQueryData<AttemptState>(attemptKey, { attempt, outcome: 'submitting', requestId });
    try {
      const { outcome, requestId: returnedId } = await (recover ? transport.recover(attempt, requestId) : transport.submit(attempt));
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
    if (active.current || unresolved || !method) return;
    setInvalid(undefined);
    const values = new FormData(event.currentTarget);
    let offline: OfflineEvidence | undefined;
    if (method === 'offline') {
      const reference = String(values.get('reference') ?? '').trim();
      const referenceNamespace = String(values.get('referenceNamespace') ?? '').trim();
      if (!reference || reference.length > 255 || !/^[A-Za-z0-9_.:-]{1,96}$/.test(referenceNamespace)) {
        setInvalid('evidence');
        return;
      }
      offline = { reference, referenceNamespace };
    }
    const reason = String(values.get('reason') ?? '').trim() || undefined;
    let command: unknown;
    if (mode === 'FULL') {
      if (!fullAvailable) return;
      command = { mode, captureId, reason };
    } else {
      if (!partialAvailable) return;
      const allocations: Allocation[] = [];
      for (const target of targets) {
        const raw = String(values.get(target.key) ?? '').trim();
        if (!raw) continue;
        const amountMinor = minorRefund(raw, projection.currency);
        if (!amountMinor || BigInt(amountMinor) > BigInt(target.balance)) {
          setInvalid('amount');
          return;
        }
        allocations.push({ ...target.allocation, amountMinor });
      }
      const total = allocations.reduce((amount, line) => amount + BigInt(line.amountMinor), zero);
      if (allocations.length > 100 || (fullRemainingMinor !== null && total > BigInt(fullRemainingMinor))) {
        setInvalid('amount');
        return;
      }
      command = { mode, captureId, allocations, reason };
    }
    const parsed = orderRefundCommand.safeParse(command);
    if (!parsed.success) { setInvalid('amount'); return; }
    void send({ key: crypto.randomUUID(), command: parsed.data, ...(offline && { offline }) }, false);
  }

  const outcome = state?.outcome === 'submitting' ? 'pending' : state?.outcome;
  const status = outcome && state?.attempt.offline && (outcome === 'completed' || outcome === 'pending' || outcome === 'failed')
    ? methods[outcome] : outcome ? copy[outcome] : undefined;
  const recoverable = state?.attempt.offline ? !!offlinePort : true;

  return <section aria-label={copy.title} className="space-y-3">
    <h3 className="font-semibold">{copy.title}</h3>
    {status && <p role={outcome === 'unknown' || outcome === 'failed' ? 'alert' : 'status'}>{status}</p>}
    {unresolved && state ? <button type="button" disabled={busy || !recoverable || state.outcome === 'submitting'} onClick={() => void send(state.attempt, true)}>{copy.recover}</button>
      : method && <form onSubmit={submit}>
        <fieldset disabled={busy} className="space-y-3">
          {providerAvailable && offlineAvailable && <label>{methods.label} <select value={method}
            onChange={event => { setMethod(event.target.value === 'offline' ? 'offline' : 'provider'); setInvalid(undefined); }}>
            <option value="provider">{methods.provider}</option>
            <option value="offline">{methods.offline}</option>
          </select></label>}
          <p>{method === 'offline' ? methods.offlineNotice : methods.providerNotice}</p>
          <label>{copy.mode} <select value={mode} onChange={event => { setMode(event.target.value === 'FULL' ? 'FULL' : 'PARTIAL'); setInvalid(undefined); }}>
            {partialAvailable && <option value="PARTIAL">{copy.partial}</option>}
            {fullAvailable && <option value="FULL">{copy.full}</option>}
          </select></label>
          {mode === 'PARTIAL' ? <div className="grid gap-2">{targets.map(target => <label key={target.key}>
            {target.label} · {copy.remaining} {money(target.balance)} <input name={target.key} inputMode="decimal" />
          </label>)}</div>
            : <p>{fullAvailable && fullRemainingMinor !== null ? `${copy.fullTotal}: ${money(fullRemainingMinor)}` : copy.fullUnavailable}</p>}
          <label>{copy.reason} <input name="reason" maxLength={500} /></label>
          {method === 'offline' && <>
            <label>{methods.reference} <input name="reference" required maxLength={255} /></label>
            <label>{methods.namespace} <input name="referenceNamespace" required maxLength={96} /></label>
          </>}
          <button type="submit" disabled={mode === 'FULL' ? !fullAvailable : !partialAvailable}>{method === 'offline' ? methods.offline : copy.submit}</button>
        </fieldset>
      </form>}
    {invalid && <p role="alert">{invalid === 'evidence' ? methods.invalid : copy.invalid}</p>}
  </section>;
}
