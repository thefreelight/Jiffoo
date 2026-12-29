'use client';

import { useRef, useState, type FormEvent } from 'react';

// An HTTP adapter owns credentials, owner verification and post-exchange navigation.
export type GuestRecoveryPort = {
  request(input: { orderNumber: string; email: string; purpose: 'recover' | 'claim' }): Promise<void>;
  claim(): Promise<void>;
};
type Copy = Record<'title' | 'email' | 'number' | 'request' | 'accepted' | 'failed' | 'claim' | 'claimTitle' | 'confirmClaim', string>;

export function GuestOrderRecovery({ port, copy, purpose = 'recover', canClaim = false }: {
  port: GuestRecoveryPort; copy: Copy; purpose?: 'recover' | 'claim'; canClaim?: boolean;
}) {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);

  async function run(operation: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true); setFailed(false);
    try { await operation(); }
    catch { setFailed(true); }
    finally { locked.current = false; setBusy(false); }
  }

  function request(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const orderNumber = String(form.get('number') ?? '').trim(), email = String(form.get('email') ?? '').trim();
    if (!orderNumber || !email) return;
    void run(async () => { await port.request({ orderNumber, email, purpose }); setAccepted(true); });
  }

  return <section aria-label={copy.title} className="space-y-4">
    {canClaim ? <>
      {confirming ? <div role="group" aria-label={copy.claimTitle}>
        <p>{copy.claimTitle}</p>
        <button type="button" disabled={busy} onClick={() => void run(() => port.claim())}>{copy.confirmClaim}</button>
      </div> : <button type="button" onClick={() => setConfirming(true)}>{copy.claim}</button>}
    </> : accepted ? <p role="status">{copy.accepted}</p> : <form onSubmit={request}>
      <fieldset disabled={busy} className="space-y-3">
        <label className="block">{copy.number}<input name="number" required className="block w-full rounded border border-line p-2" /></label>
        <label className="block">{copy.email}<input name="email" type="email" autoComplete="email" required className="block w-full rounded border border-line p-2" /></label>
        <button type="submit">{copy.request}</button>
      </fieldset>
    </form>}
    {failed && <p role="alert">{copy.failed}</p>}
  </section>;
}
