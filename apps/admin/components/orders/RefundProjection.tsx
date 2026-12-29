'use client';

import { useRef, useState, type FormEvent } from 'react';

// View data supplied only by a checked adapter. Never derive a refundable balance from order totals.
export type CaptureRefundView = {
  id: string;
  label: string;
  currency: string;
  completed: string;
  pending: string;
  remaining: string;
  entries: Array<{ id: string; amount: string; label: string; reference?: string }>;
  enabledActions: Array<'offline' | 'provider'>;
};
type RefundInput = { captureId: string; currency: string; amount: string; reason: string; reference?: string; referenceNamespace?: string };
type RefundAttempt = { channel: 'offline' | 'provider'; key: string; input: Readonly<RefundInput> };
type AttemptResult = { kind: 'accepted' | 'pending' | 'failed' | 'unknown' };
export type RefundPort = {
  submit(attempt: RefundAttempt): Promise<AttemptResult>;
  recover(attempt: RefundAttempt): Promise<AttemptResult>;
};
type Copy = Record<'title' | 'completed' | 'pending' | 'remaining' | 'offline' | 'provider' | 'reference' | 'amount' | 'reason' | 'submit' | 'unknown' | 'check' | 'failed' | 'accepted', string> & { referenceNamespace?: string };

export function RefundProjection({ captures, port, copy, onRefresh }: {
  captures: CaptureRefundView[]; port: RefundPort; copy: Copy; onRefresh(): void;
}) {
  const [selection, setSelection] = useState<{ captureId: string; channel: RefundAttempt['channel'] }>();
  const [attempt, setAttempt] = useState<RefundAttempt>();
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<AttemptResult['kind']>();
  const inFlight = useRef(false);
  const selected = captures.find(capture => capture.id === selection?.captureId);
  const unresolved = !!attempt && outcome !== 'accepted' && outcome !== 'failed';

  async function run(operation: RefundAttempt, recover: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const result = await (recover ? port.recover(operation) : port.submit(operation));
      setOutcome(result.kind);
      if (result.kind === 'accepted' || result.kind === 'failed') setSelection(undefined);
      if (result.kind === 'accepted' || result.kind === 'pending') onRefresh();
    } catch { setOutcome('unknown'); }
    finally { inFlight.current = false; setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !selection || unresolved || inFlight.current || !selected.enabledActions.includes(selection.channel)) return;
    const fields = new FormData(event.currentTarget);
    const amount = String(fields.get('amount') ?? '').trim(), reason = String(fields.get('reason') ?? '').trim();
    const reference = String(fields.get('reference') ?? '').trim();
    const referenceNamespace = String(fields.get('referenceNamespace') ?? '').trim();
    if (!/^\d+(?:\.\d+)?$/.test(amount) || !/[1-9]/.test(amount) || (selection.channel === 'offline' && (!reference || !/^[A-Za-z0-9_.:-]{1,96}$/.test(referenceNamespace)))) return;
    const next = { channel: selection.channel, key: crypto.randomUUID(), input: Object.freeze({
      captureId: selected.id, currency: selected.currency, amount, reason, ...(reference ? { reference, referenceNamespace } : {}),
    }) };
    setAttempt(next); setOutcome(undefined);
    void run(next, false);
  }

  return <section aria-label={copy.title} className="space-y-4">
    {captures.map(capture => <section key={capture.id} aria-label={capture.label} className="space-y-2 rounded-lg border border-border p-4">
      <h3 className="font-semibold">{capture.label}</h3>
      <dl className="grid grid-cols-2 gap-2 md:grid-cols-3">
        {(['completed', 'pending', 'remaining'] as const).map(key => <div key={key}><dt>{copy[key]}</dt><dd className="tabular-nums">{capture[key]} {capture.currency}</dd></div>)}
      </dl>
      <ul>{capture.entries.map(entry => <li key={entry.id}>{entry.label} · {entry.amount} {capture.currency}{entry.reference && <> · {entry.reference}</>}</li>)}</ul>
      <div className="flex gap-3">{capture.enabledActions.map(channel => <button type="button" key={channel} disabled={busy || unresolved}
        onClick={() => { setSelection({ captureId: capture.id, channel }); setOutcome(undefined); setAttempt(undefined); }}>{copy[channel]}</button>)}</div>
    </section>)}
    {selected && selection && !unresolved && <form key={selected.id + ':' + selection.channel} onSubmit={submit} className="space-y-3">
      <fieldset disabled={busy} className="grid gap-2">
        <legend>{copy[selection.channel]}</legend>
        <label>{copy.amount} ({selected.currency}) <input name="amount" inputMode="decimal" required /></label>
        <label>{copy.reason} <input name="reason" /></label>
        {selection.channel === 'offline' && <><label>{copy.referenceNamespace ?? 'Reference namespace'} <input name="referenceNamespace" required pattern="[A-Za-z0-9_.:\-]{1,96}" /></label>
          <label>{copy.reference} <input name="reference" required maxLength={256} /></label></>}
        <button type="submit">{copy.submit}</button>
      </fieldset>
    </form>}
    {outcome && <p role={outcome === 'unknown' || outcome === 'failed' ? 'alert' : 'status'}>{copy[outcome]}</p>}
    {attempt && unresolved && <button type="button" disabled={busy} onClick={() => void run(attempt, true)}>{copy.check}</button>}
  </section>;
}
