'use client';

import { useRef, useState, type FormEvent } from 'react';
import type { Address } from '@/lib/checkout-types';
import { addressFields } from '@/lib/form-validation';
import type { AddressBook, AddressBookPort, AddressEntry, AddressMutation } from '@/lib/address-book';

type Copy = Record<'title' | 'empty' | 'add' | 'edit' | 'remove' | 'confirmRemove' | 'makeDefault' | 'default' | 'label' | 'save' | 'cancel' | 'changed' | 'failed', string> & Record<keyof Address, string>;

export function AddressBookPanel({ initial, port, copy, countries }: {
  initial: AddressBook;
  port: AddressBookPort;
  copy: Copy;
  countries: Array<{ code: string; name: string }>;
}) {
  const [book, setBook] = useState(initial);
  const [editing, setEditing] = useState<AddressEntry | 'new' | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const pending = useRef(false);

  async function apply(operation: AddressMutation) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true); setNotice('');
    try {
      const result = await port.mutate(operation, book.revision);
      if (result.kind === 'conflict') {
        setBook(await port.read());
        setNotice(copy.changed);
        setEditing(null);
        setRemoving(null);
        return;
      }
      setBook(result.book);
      setEditing(null);
      setRemoving(null);
    } catch { setNotice(copy.failed); }
    finally { pending.current = false; setBusy(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const form = new FormData(event.currentTarget);
    const address = Object.fromEntries(addressFields.map(key => [key, String(form.get(key) ?? '').trim()])) as Address;
    void apply({ kind: 'save', ...(editing === 'new' ? {} : { entryId: editing.id }), label: String(form.get('label') ?? '').trim(), address });
  }

  return <section aria-label={copy.title} className="space-y-4">
    {notice && <p role="alert">{notice}</p>}
    {!book.items.length && <p>{copy.empty}</p>}
    <ul className="space-y-4">{book.items.map(entry => <li key={entry.id} className="space-y-2 rounded-lg border border-line p-4">
      <p className="font-medium">{entry.label}</p>
      <address className="not-italic">{[entry.address.firstName, entry.address.lastName].filter(Boolean).join(' ')}<br />
        {[entry.address.addressLine1, entry.address.addressLine2, entry.address.city, entry.address.state, entry.address.postalCode, entry.address.country].filter(Boolean).join(', ')}
      </address>
      {book.defaultAddressId === entry.id && <p>{copy.default}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={() => { setEditing(entry); setRemoving(null); }}>{copy.edit}</button>
        {book.defaultAddressId !== entry.id && <button type="button" disabled={busy} onClick={() => void apply({ kind: 'make-default', entryId: entry.id })}>{copy.makeDefault}</button>}
        <button type="button" disabled={busy} onClick={() => setRemoving(entry.id)}>{copy.remove}</button>
      </div>
      {removing === entry.id && <div className="flex gap-3"><button type="button" disabled={busy} onClick={() => void apply({ kind: 'remove', entryId: entry.id })}>{copy.confirmRemove}</button><button type="button" disabled={busy} onClick={() => setRemoving(null)}>{copy.cancel}</button></div>}
    </li>)}</ul>
    <button type="button" disabled={busy} onClick={() => { setEditing('new'); setRemoving(null); }}>{copy.add}</button>
    {editing && <form key={editing === 'new' ? editing : editing.id} onSubmit={save}>
      <fieldset disabled={busy} className="grid gap-3 md:grid-cols-2">
        <legend>{editing === 'new' ? copy.add : copy.edit}</legend>
        <label>{copy.label}<input name="label" defaultValue={editing === 'new' ? '' : editing.label} className="block w-full rounded border border-line p-2" /></label>
        {addressFields.map(field => <label key={field}>{copy[field]}
          {field === 'country' ? <select name={field} defaultValue={editing === 'new' ? '' : editing.address[field]} required className="block w-full rounded border border-line p-2">
            <option value="" />{countries.map(country => <option key={country.code} value={country.code}>{country.name}</option>)}
          </select> : <input name={field} type={field === 'phone' ? 'tel' : 'text'} defaultValue={editing === 'new' ? '' : editing.address[field]}
            required={!['addressLine2', 'state', 'postalCode'].includes(field)} className="block w-full rounded border border-line p-2" />}
        </label>)}
        <div className="flex gap-3"><button type="submit">{copy.save}</button><button type="button" onClick={() => setEditing(null)}>{copy.cancel}</button></div>
      </fieldset>
    </form>}
  </section>;
}
