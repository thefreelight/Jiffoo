'use client';

import { useState, type FormEvent } from 'react';
import { KeyRound } from 'lucide-react';
import type { ShopLocale } from '@/lib/locale';
import { useShopAvailability } from '@/lib/client-availability';
import { storefrontMessages } from '@/lib/storefront-messages';
import { listPasskeys, registerPasskey, removePasskey, type ShopPasskey } from '@/lib/passkeys';

type Action = { kind: 'add' } | { kind: 'remove'; key: ShopPasskey };

export function PasskeySettings({ locale }: { locale: ShopLocale }) {
  const { passkeys: t, account } = storefrontMessages(locale);
  const [keys, setKeys] = useState<ShopPasskey[]>();
  const [action, setAction] = useState<Action>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const availability = useShopAvailability(locale);
  const disabled = busy || availability.blocked;
  const describe = (key: ShopPasskey) =>
    `${t.created} ${new Date(key.createdAt).toLocaleString(locale)} · ${key.id.slice(-6)}`;

  const load = async () => {
    if (disabled) return;
    availability.clear();
    setBusy(true);
    setKeys(undefined);
    setError('');
    try {
      setKeys(await listPasskeys());
    } catch (e) {
      if (!availability.capture(e)) setError(t.loadFailed);
    } finally {
      setBusy(false);
    }
  };

  const choose = (selection?: Action) => {
    setAction(selection);
    setError('');
    setMessage('');
  };

  const confirm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!action || disabled) return;
    const form = event.currentTarget;
    const password = String(new FormData(form).get('password') || '');
    form.reset();
    availability.clear();
    setBusy(true);
    setMessage('');
    setError('');
    try {
      if (action.kind === 'add') await registerPasskey(password);
      else await removePasskey(action.key.id, password);
      setMessage(action.kind === 'add' ? t.added : t.removed);
      setAction(undefined);
      await load();
    } catch (e) {
      if (!availability.capture(e)) {
        const code = e instanceof Error ? e.message : '';
        setError(code === 'PASSKEY_UNSUPPORTED' ? t.unsupported : code === 'INVALID_PASSWORD' ? account.invalidPassword : t.failed);
      }
    } finally {
      setBusy(false);
    }
  };

  return <details className="border-t border-line pt-5" onToggle={event => {
    if (event.currentTarget.open) void load();
    else choose();
  }}>
    <summary className="cursor-pointer font-medium">{t.title}</summary>
    <section aria-label={t.title} aria-busy={busy} className="mt-4 space-y-4 text-sm">
      <p className="text-subtle">{t.hint}</p>
      {!keys && !busy && <button type="button" disabled={disabled} className="underline" onClick={load}>{t.retry}</button>}
      {keys && keys.length === 0 && <p>{t.empty}</p>}
      {!!keys?.length && <ul className="divide-y divide-line">
        {keys.map(key => <li key={key.id} className="flex items-center gap-3 py-3">
          <KeyRound size={18} aria-hidden="true" />
          <span className="flex-1">{describe(key)}</span>
          <button type="button" className="text-destructive underline" disabled={disabled || !!action}
            aria-label={`${t.remove} ${describe(key)}`} onClick={() => choose({ kind: 'remove', key })}>{t.remove}</button>
        </li>)}
      </ul>}
      {keys && !action && <button type="button" disabled={disabled} onClick={() => choose({ kind: 'add' })}
        className="rounded-shop bg-action px-4 py-2 text-action-ink">{t.add}</button>}
      {action && <form onSubmit={confirm} className="space-y-3 rounded-shop border border-line p-4">
        {action.kind === 'remove' && <p><strong>{describe(action.key)}</strong><br />{t.removeHint}</p>}
        <p>{t.confirm}</p>
        <label className="block">{account.currentPassword}
          <input name="password" type="password" required autoComplete="current-password" disabled={disabled}
            className="mt-1 h-10 w-full rounded-md border border-[var(--shop-border-strong)] bg-canvas px-3 text-ink" />
        </label>
        <div className="flex items-center gap-4">
          <button type="submit" disabled={disabled} className="rounded-shop bg-action px-4 py-2 text-action-ink">
            {action.kind === 'add' ? t.add : t.remove}
          </button>
          <button type="button" disabled={busy} onClick={() => choose()}>{t.cancel}</button>
        </div>
      </form>}
      {(availability.message || error) && <p role="alert" className="text-destructive">{availability.message || error}</p>}
      {(busy || message) && <p role="status">{busy ? action ? t.waiting : t.loading : message}</p>}
    </section>
  </details>;
}
