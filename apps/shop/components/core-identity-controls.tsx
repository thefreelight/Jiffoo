'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from 'shared/src/i18n/react';
import { coreIdentity } from '@/lib/self-hosted-identity';
import type { ShopLocale } from '@/lib/locale';
import { canUnlinkIdentity, type IdentityConnection, type IdentityProvider } from '@/lib/social-auth';

export function CoreIdentityControls({ locale, linking = false }: { locale: ShopLocale; linking?: boolean }) {
  const t = useT();
  const [providers, setProviders] = useState<IdentityProvider[]>([]);
  const [connections, setConnections] = useState<IdentityConnection[]>([]);
  const [hasPassword, setHasPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inFlight = useRef(false);
  const text = (key: string, fallback: string) => {
    const value = t?.(key);
    return value && value !== key ? value : fallback;
  };

  const load = useCallback(async (signal?: AbortSignal) => {
    const [offered, linked] = await Promise.all([coreIdentity.providers(), linking ? coreIdentity.connections() : null]);
    if (signal?.aborted) return;
    if (!offered.success || !offered.data || (linked && (!linked.success || !linked.data))) throw new Error('Identity unavailable');
    setProviders(offered.data.providers.filter(provider => provider.ready && /^[a-z][a-z0-9-]{0,99}$/.test(provider.slug)));
    if (linked?.data) {
      setConnections(linked.data.identities);
      setHasPassword(linked.data.hasPassword);
    }
  }, [linking]);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [load]);

  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    try { await operation(); }
    catch { setFailed(true); }
    finally { inFlight.current = false; setBusy(false); }
  }

  const available = providers.filter(provider => !linking || !connections.some(connection => connection.providerSlug === provider.slug));
  if (!available.length && !connections.length && !failed) return null;
  const heading = linking ? text('shop.auth.identity.connections', 'Connected accounts') : text('shop.auth.identity.signIn', 'Other sign-in methods');
  return (
    <section className="mx-auto w-full max-w-md space-y-3 px-4 py-6" aria-label={heading}>
      <h2 className="text-lg font-semibold">{heading}</h2>
      {connections.map(connection => (
        <div key={connection.id} className="flex justify-between gap-3">
          <span>{connection.label}</span>
          <button type="button" disabled={busy || !canUnlinkIdentity(hasPassword, connections, connection.id)}
            className="underline disabled:opacity-50" onClick={() => void run(async () => {
              if (!canUnlinkIdentity(hasPassword, connections, connection.id)) return;
              const outcome = await coreIdentity.unlink(connection.id);
              if (!outcome.success) throw new Error('Identity unlink rejected');
              await load();
            })}>
            {text('shop.auth.identity.unlink', 'Unlink')}
          </button>
        </div>
      ))}
      {available.map(provider => (
        <button key={provider.slug} type="button" className="w-full rounded border px-4 py-2" disabled={busy}
          onClick={() => void run(async () => {
            const next = linking ? `/${locale}/profile/settings`
              : new URLSearchParams(window.location.search).get('next') ?? `/${locale}/profile`;
            const result = await coreIdentity.start(provider.slug, linking ? 'link' : 'login', locale, next);
            if (!result.success || !result.data?.authorizationUrl) throw new Error('Identity start rejected');
            const destination = new URL(result.data.authorizationUrl);
            if (!['http:', 'https:'].includes(destination.protocol) || destination.username || destination.password) {
              throw new Error('Invalid identity provider destination');
            }
            window.location.assign(destination.href);
          })}>
          {text(linking ? 'shop.auth.identity.linkProvider' : 'shop.auth.identity.continueWith',
            linking ? 'Link {provider}' : 'Continue with {provider}').replace('{provider}', provider.label)}
        </button>
      ))}
      {failed && <p role="alert">{text('shop.auth.identity.unavailable', 'Social sign-in is temporarily unavailable.')}</p>}
    </section>
  );
}
