'use client';
import { useRef, useState } from 'react';
import { useLocale, useT } from 'shared/src/i18n/react';
import { pluginMessage, type PluginLabel } from 'shared/src/i18n/messages/admin-plugins';
import { marketplaceApi, marketplaceErrorKey, useMarketplaceCatalog, useMarketplaceInstall, useMarketplaceStatus, type MarketplaceEntry } from '@/lib/marketplace';
import { PluginInstallPreview } from './PluginUpload';
import type { PluginUploadPreview, PluginUploadOperation } from '@/lib/plugin-upload';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

function useCorePluginLocale() {
  const locale = useLocale();
  return locale === 'zh-Hans' || locale === 'zh-Hant' ? locale : 'en';
}

function MarketplaceRow({ entry, testSigningMode }: { entry: MarketplaceEntry; testSigningMode: boolean }) {
  const locale = useCorePluginLocale(), t = useT(), c = (key: PluginLabel) => pluginMessage(locale, key);
  const text = (key: string) => t('merchant.plugins.marketplace.' + key);
  const mutation = useMarketplaceInstall();
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [preview, setPreview] = useState<PluginUploadPreview | null>(null), [operation, setOperation] = useState<PluginUploadOperation | null>(null);
  const submitting = useRef(false);
  const latest = [...entry.versions].sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }))[0];
  const installed = latest?.version === entry.installedVersion;
  const secondary = Boolean(entry.installedVersion) || !latest?.compatible;
  async function inspect() {
    if (!latest || submitting.current) return;
    submitting.current = true; setBusy(true); setOpen(true); setError(''); setPreview(null); setOperation(null);
    try { setPreview(await marketplaceApi.preview(entry.id, latest.version)); }
    catch (cause) { setError(text(marketplaceErrorKey(cause))); }
    finally { submitting.current = false; setBusy(false); }
  }
  async function install() {
    if (!preview || submitting.current || !latest) return;
    submitting.current = true; setBusy(true); setError('');
    try {
      await mutation.mutateAsync({ pluginId: entry.id, version: latest.version, previewToken: preview.previewToken, confirmMigrations: preview.migrationPlan.changesDatabase, progress: setOperation });
      setOpen(false);
    } catch (cause) { setError(text(marketplaceErrorKey(cause))); }
    finally { submitting.current = false; setBusy(false); }
  }
  return <article aria-label={entry.name} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3.5 last:border-b-0">
    <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-raised font-semibold text-muted-foreground">{entry.name.slice(0, 1)}</span>
    <div className="min-w-0 flex-1 basis-[260px] space-y-[3px]"><div className="flex flex-wrap items-center gap-2"><h2 className="min-w-0 break-words font-medium">{entry.name}</h2><span className="rounded border border-border px-1.5 text-[11px] text-muted-foreground">{text('verifiedAtInstall')}</span></div><p className="break-words text-xs text-muted-foreground">{entry.description}</p><p className="text-xs text-faint">{text('publisher')} {entry.publisherId} · {c('latest')} <span className="font-mono">{latest?.version}</span>{entry.installedVersion && ` · ${pluginMessage(locale, entry.updateAvailable ? 'marketUpdate' : 'marketInstalled', { version: entry.installedVersion })}`}{latest && !latest.compatible && ` · ${c('marketIncompatible')} (${latest.minApiVersion})`}</p></div>
    <Button size="sm" variant={secondary ? 'outline' : 'default'} className={secondary ? 'bg-ground disabled:text-faint disabled:opacity-100' : 'disabled:bg-raised disabled:text-faint disabled:opacity-100'} disabled={busy || !latest?.compatible || installed} onClick={() => void inspect()}>{busy ? text('installing') : !latest?.compatible ? text('incompatible') : installed ? text('installed') : entry.updateAvailable ? text('update') : text('install')}</Button>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader className="text-left"><DialogTitle className="text-[15px]">{busy && operation ? c('installing') : c('confirm')}</DialogTitle><DialogDescription>{entry.name}</DialogDescription></DialogHeader>{error && <p role="alert">{error}</p>}{preview && !operation && <PluginInstallPreview preview={preview} testSigningMode={testSigningMode} />}{busy && <p role="status">{operation ? pluginMessage(locale, 'progress', { name: entry.name, count: operation.committedPrefix }) : text('loading')}</p>}<div className="flex justify-end gap-2"><Button variant="outline" className="bg-ground" disabled={busy} onClick={() => setOpen(false)}>{t('common.actions.cancel')}</Button><Button disabled={busy || !preview || !preview.compatibility.compatible} onClick={() => void install()}>{c('confirm')}</Button></div></DialogContent></Dialog>
  </article>;
}

export function CorePluginMarketplace() {
  const t = useT();
  const status = useMarketplaceStatus();
  const catalog = useMarketplaceCatalog(status.data?.configured === true);
  const text = (key: string) => t('merchant.plugins.marketplace.' + key);
  if (status.isLoading || catalog.isLoading) return <p role="status">{text('loading')}</p>;
  if (status.error || catalog.error) return <p role="alert">{text('loadError')} <Button variant="outline" onClick={() => void (status.error ? status.refetch() : catalog.refetch())}>{t('common.actions.retry')}</Button></p>;
  if (!status.data?.configured) return <p>{text('notConfigured')}</p>;
  if (!catalog.data?.items.length) return <p>{pluginMessage('en', 'empty')}</p>;
  return <section aria-label={text('title')}>{catalog.data.items.map(entry => <MarketplaceRow key={entry.id} entry={entry} testSigningMode={status.data.testSigningMode} />)}</section>;
}
