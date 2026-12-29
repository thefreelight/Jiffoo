'use client';

import { useRef, useState, type FormEvent } from 'react';
import { shipmentAllocationCommand, type AdvancedOrderProjection } from 'shared/src/advanced-orders';

type Action = 'start' | 'retry' | 'allocateShipment';
type Attempt = Readonly<{ action: Action; unitIds: readonly string[]; key: string }>;
type Result = 'accepted' | 'pending' | 'unknown' | 'rejected';
export type AdvancedFulfillmentPort = {
  submit(attempt: Attempt): Promise<Result>;
  recover(attempt: Attempt): Promise<Result>;
};

const copy = {
  en: { title: 'Fulfillment operations', start: 'Start fulfillment', retry: 'Retry fulfillment', allocateShipment: 'Create package', submit: 'Confirm selection', recover: 'Check original operation', accepted: 'Operation accepted.', pending: 'Operation pending.', unknown: 'Result unknown. Check the original operation.', rejected: 'Operation rejected.', none: 'No eligible units.' },
  'zh-Hans': { title: '履约操作', start: '开始履约', retry: '重试履约', allocateShipment: '创建包裹', submit: '确认所选单元', recover: '核对原操作', accepted: '操作已受理。', pending: '操作处理中。', unknown: '结果未知，请核对原操作。', rejected: '操作被拒绝。', none: '没有符合条件的单元。' },
  'zh-Hant': { title: '履約操作', start: '開始履約', retry: '重試履約', allocateShipment: '建立包裹', submit: '確認所選單元', recover: '核對原操作', accepted: '操作已受理。', pending: '操作處理中。', unknown: '結果未知，請核對原操作。', rejected: '操作遭拒絕。', none: '沒有符合資格的單元。' },
} as const;

export function AdvancedFulfillmentActions({ projection, locale, unitNames, allowed, port, onChanged }: {
  projection: AdvancedOrderProjection;
  locale: string;
  unitNames: Readonly<Record<string, string>>;
  allowed: readonly Action[];
  port: AdvancedFulfillmentPort;
  onChanged(): void;
}) {
  const labels = copy[locale as keyof typeof copy] ?? copy.en;
  const [action, setAction] = useState<Action>();
  const [attempt, setAttempt] = useState<Attempt>();
  const [result, setResult] = useState<Result>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const unresolved = !!attempt && result !== 'accepted' && result !== 'rejected';
  const selected = action && allowed.includes(action) ? action : allowed[0];
  if ((projection.evidence !== 'UNIT_LEVEL' || !selected) && !unresolved) return null;
  const eligible = selected ? projection.units.filter(unit => unit.eligibility[selected]) : [];

  async function send(operation: Attempt, recover: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const outcome = await (recover ? port.recover(operation) : port.submit(operation));
      setResult(outcome);
      if (outcome === 'accepted' || outcome === 'pending') onChanged();
    } catch { setResult('unknown'); }
    finally { inFlight.current = false; setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || unresolved || inFlight.current) return;
    const values = new FormData(event.currentTarget).getAll('unitId');
    const parsed = shipmentAllocationCommand.safeParse({ unitIds: values });
    if (!parsed.success || (selected !== 'allocateShipment' && parsed.data.unitIds.length !== 1)
      || parsed.data.unitIds.some(id => !eligible.some(unit => unit.unitId === id))) return;
    const next = { action: selected, unitIds: parsed.data.unitIds, key: crypto.randomUUID() };
    setAttempt(next);
    setResult(undefined);
    void send(next, false);
  }

  return <section aria-label={labels.title} className="space-y-3">
    <h3 className="font-semibold">{labels.title}</h3>
    {result && <p role={result === 'unknown' || result === 'rejected' ? 'alert' : 'status'}>{labels[result]}</p>}
    {unresolved && attempt ? <button type="button" disabled={busy} onClick={() => void send(attempt, true)}>{labels.recover}</button>
      : selected && <form key={selected} onSubmit={submit}>
        <fieldset disabled={busy} className="grid gap-2">
          <legend className="sr-only">{labels.title}</legend>
          <select aria-label={labels.title} value={selected}
            onChange={event => setAction(allowed.find(value => value === event.target.value))}>
            {allowed.map(value => <option key={value} value={value}>{labels[value]}</option>)}
          </select>
          {eligible.length ? eligible.map(unit => <label key={unit.unitId}>
            <input type={selected === 'allocateShipment' ? 'checkbox' : 'radio'} name="unitId" value={unit.unitId} /> {unitNames[unit.unitId] ?? unit.unitId}
          </label>) : <p>{labels.none}</p>}
          <button type="submit" disabled={!eligible.length}>{labels.submit}</button>
        </fieldset>
      </form>}
  </section>;
}
