'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import type { ShopLocale } from '@/lib/locale';
import { availabilityFetch } from '@/lib/client-availability';
import { guestRecoveryFragment } from '@/lib/guest-contract';
import { transactionTransport } from '@/lib/transaction-transport';
import { guestCopy } from './guest-checkout-actions';
import { GuestOrderRecovery } from './guest-order-recovery';

const transport = () => transactionTransport((path, init) => availabilityFetch('/bff' + path, init));
export function GuestRecoveryEntry({ locale, purpose }: { locale: ShopLocale; purpose: 'recover' | 'claim' }) {
  const copy = guestCopy[locale];
  return <GuestOrderRecovery copy={{ ...copy, title: copy.recover }} purpose={purpose} port={{
    async request(input) {
      const result = await transport().requestGuestRecovery({ ...input, purpose: input.purpose === 'claim' ? 'CLAIM' : 'RECOVER' });
      if (result.status !== 202) throw new Error('Recovery unavailable');
    },
    async claim() { throw new Error('A claim link is required'); },
  }} />;
}

export function GuestRecoveryHandoff({ locale }: { locale: ShopLocale }) {
  const copy = guestCopy[locale];
  const proof = useRef<ReturnType<typeof guestRecoveryFragment>>(null);
  const [intent, setIntent] = useState<'RECOVER' | 'CLAIM' | null>(null);
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const running = useRef(false);
  useEffect(() => {
    if (!location.hash) return;
    const current = guestRecoveryFragment(location.hash);
    history.replaceState(null, '', location.pathname);
    proof.current = current;
    queueMicrotask(() => { setIntent(current?.purpose ?? null); if (!current) setFailed(true); });
  }, []);
  async function proceed() {
    const current = proof.current;
    if (!current || running.current) return;
    running.current = true;
    setBusy(true); setFailed(false);
    try {
      const client = transport();
      const response = current.purpose === 'RECOVER' ? await client.exchangeGuestRecovery(current.token) : await client.claimGuestOrder(current.orderId, current.token);
      const result = await response.json();
      if (!response.ok || result.success !== true || result.data?.orderId !== current.orderId) throw new Error('Recovery rejected');
      proof.current = null;
      location.replace(`/${locale}/${current.purpose === 'RECOVER' ? 'guest-order' : 'account/orders'}/${encodeURIComponent(current.orderId)}`);
    } catch { setFailed(true); }
    finally { running.current = false; setBusy(false); }
  }
  return <main className="mx-auto max-w-xl space-y-4 p-6">
    <h1>{copy.recover}</h1>
    {failed && <p role="alert">{copy.failed}</p>}
    {intent === 'CLAIM' && <><p>{copy.claimTitle}</p>
      <Link href={`/${locale}/login`} target="_blank" rel="noopener noreferrer">{copy.signIn}</Link></>}
    {intent && <button type="button" disabled={busy} onClick={() => void proceed()}>{intent === 'CLAIM' ? copy.confirmClaim : copy.recover}</button>}
    <Link href={`/${locale}/guest-order`}>{copy.request}</Link>
  </main>;
}
