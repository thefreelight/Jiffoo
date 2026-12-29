'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import type { AddressBook, DeliveryChoice } from '@/lib/address-book';
import { deliveryCurrent } from '@/lib/address-book';

export function CheckoutDeliveryChoice({ book, value, onSaved, onOneTime, oneTime, copy }: {
  book: AddressBook;
  value: DeliveryChoice | null;
  onSaved(choice: Extract<DeliveryChoice, { kind: 'saved' }>): void;
  onOneTime(): void;
  oneTime: ReactNode;
  copy: { title: string; oneTime: string; default: string; changed: string };
}) {
  return <fieldset className="space-y-2">
    <legend>{copy.title}</legend>
    {value?.kind === 'saved' && !deliveryCurrent(book, value) && <p role="alert">{copy.changed}</p>}
    {book.items.map(entry => <label key={entry.id} className="block">
      <input type="radio" name="delivery-choice" checked={value?.kind === 'saved' && value.id === entry.id && value.version === entry.version}
        onChange={() => onSaved({ kind: 'saved', id: entry.id, version: entry.version })} />{' '}
      {[entry.label, entry.address.addressLine1, entry.address.city].filter(Boolean).join(' · ')}{entry.id === book.defaultAddressId && <> · {copy.default}</>}
    </label>)}
    <label className="block"><input type="radio" name="delivery-choice" checked={value?.kind === 'one-time'} onChange={onOneTime} /> {copy.oneTime}</label>
    {value?.kind === 'one-time' && oneTime}
  </fieldset>;
}

export type VerifiedDiscount = { id: string; label: string; formattedAmount: string };

export function PromotionInput({ onApply, onClear, discounts, notice, busy, copy }: {
  onApply(code: string): void;
  onClear(): void;
  discounts: readonly VerifiedDiscount[];
  notice?: string;
  busy?: boolean;
  copy: { label: string; apply: string; clear: string; discounts: string };
}) {
  const [code, setCode] = useState('');
  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!busy && code.trim()) onApply(code.trim());
  }
  return <section className="space-y-2">
    <form onSubmit={apply} className="flex flex-wrap items-end gap-2">
      <label>{copy.label}<input className="block rounded border border-line p-2" value={code} onChange={event => setCode(event.target.value)} disabled={busy} /></label>
      <button type="submit" disabled={busy || !code.trim()}>{copy.apply}</button>
      <button type="button" disabled={busy} onClick={() => { setCode(''); onClear(); }}>{copy.clear}</button>
    </form>
    {notice && <p role="status">{notice}</p>}
    {!!discounts.length && <dl aria-label={copy.discounts}>{discounts.map(discount => <div key={discount.id} className="flex justify-between"><dt>{discount.label}</dt><dd>{discount.formattedAmount}</dd></div>)}</dl>}
  </section>;
}
