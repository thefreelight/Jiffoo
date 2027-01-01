'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useLocale, useT } from 'shared/src/i18n/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { listPasskeys, registerPasskey, removePasskey, supportsPasskeys, passkeyError, type AdminPasskey } from '@/lib/passkeys';

type Action = { kind: 'add' } | { kind: 'remove'; key: AdminPasskey };

export function ProfilePasskeys({ disabled }: { disabled: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border py-3">
    <dt className="w-24 text-muted-foreground">{t('merchant.authFlow.passkeys')}</dt>
    <dd className="flex-[1_1_200px] text-xs text-faint">{t('merchant.authFlow.passkeyHint')}</dd>
    <dd>
      <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next); }}>
        <DialogTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="h-7 px-2.5 text-xs" disabled={disabled}>
            {t('merchant.authFlow.passkeyManage')}
          </Button>
        </DialogTrigger>
        {open && <PasskeyDialog busy={busy} setBusy={setBusy} close={() => setOpen(false)} />}
      </Dialog>
    </dd>
  </div>;
}

function PasskeyDialog({ busy, setBusy, close }: {
  busy: boolean;
  setBusy: (value: boolean) => void;
  close: () => void;
}) {
  const locale = useLocale();
  const t = useT();
  const text = (key: string) => t('merchant.authFlow.' + key);
  const [keys, setKeys] = useState<AdminPasskey[] | null>(null);
  const [action, setAction] = useState<Action | null>(null);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const supported = supportsPasskeys();

  useEffect(() => {
    let active = true;
    void listPasskeys().then(items => {
      if (active) setKeys(items);
    }).catch(err => {
      if (active) setError(passkeyError(err, 'passkeyListFailed'));
    });
    return () => { active = false; };
  }, [revision]);

  const select = (next: Action | null) => {
    setError('');
    setNotice('');
    setAction(next);
  };
  const refresh = () => {
    setError('');
    setKeys(null);
    setRevision(value => value + 1);
  };
  const describe = (item: AdminPasskey) =>
    new Date(item.createdAt).toLocaleString(locale) + ' · ' + item.id.slice(-6);

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!action || busy) return;
    const password = new FormData(event.currentTarget).get('password');
    if (typeof password !== 'string' || !password) return;
    event.currentTarget.reset();
    setBusy(true);
    setError('');
    try {
      if (action.kind === 'add') await registerPasskey(password);
      else await removePasskey(action.key.id, password);
      setNotice(action.kind === 'add' ? 'passkeyAdded' : 'passkeyRemoved');
      setAction(null);
      refresh();
    } catch (err) {
      setError(passkeyError(err));
    } finally {
      setBusy(false);
    }
  }

  const title = action ? text(action.kind === 'add' ? 'passkeyAdd' : 'passkeyRemove') : text('passkeys');
  return <DialogContent showCloseButton={false} overlayClassName="bg-overlay/30" className="max-h-[calc(100dvh-32px)] w-[calc(100%_-_32px)] max-w-[440px] overflow-y-auto rounded-xl p-5">
    <DialogHeader>
      <DialogTitle className="text-[15px]">{title}</DialogTitle>
      <DialogDescription>
        {action?.kind === 'remove' ? text('passkeyRemoveNote') : text('passkeyBitwarden')}
      </DialogDescription>
    </DialogHeader>
    {notice && <p role="status" className="text-sm">{text(notice)}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{text(error)}</p>}
    {action ? (
      <form onSubmit={confirm} className="space-y-4">
        {action.kind === 'remove' && <p className="text-sm">{describe(action.key)}</p>}
        <label className="block space-y-1.5">
          {t('merchant.profileView.currentPassword')}
          <Input name="password" autoFocus type="password" autoComplete="current-password" required disabled={busy} />
        </label>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={() => select(null)}>{t('common.actions.cancel')}</Button>
          <Button type="submit" variant={action.kind === 'remove' ? 'destructive' : 'default'} disabled={busy}>
            {busy ? text('loading') : title}
          </Button>
        </DialogFooter>
      </form>
    ) : (
      <>
        {!supported && <p className="text-sm text-muted-foreground">{text('passkeyUnsupported')}</p>}
        {keys === null ? (
          error ? <Button type="button" variant="outline" onClick={refresh}>{text('retry')}</Button>
            : <p role="status">{text('loading')}</p>
        ) : keys.length === 0 ? (
          <p className="text-sm text-muted-foreground">{text('passkeyEmpty')}</p>
        ) : (
          <ul className="divide-y divide-border">
            {keys.map(item => <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className="text-[13px]">{describe(item)}</span>
              <Button type="button" size="sm" variant="outline" aria-label={text('passkeyRemove') + ' ' + describe(item)} onClick={() => select({ kind: 'remove', key: item })}>
                {text('passkeyRemove')}
              </Button>
            </li>)}
          </ul>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={close}>{text('passkeyClose')}</Button>
          <Button type="button" disabled={!supported || !keys} onClick={() => select({ kind: 'add' })}>{text('passkeyAdd')}</Button>
        </DialogFooter>
      </>
    )}
  </DialogContent>;
}
