'use client';

import Link from 'next/link';
import { formatStoreTimestamp } from 'shared/store-time';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useT } from 'shared/src/i18n/react';
import { pluginCapabilityLabel, pluginMessage, type PluginLabel } from 'shared/src/i18n/messages/admin-plugins';
import { useInstalledPlugins } from '@/lib/hooks/use-api';
import { marketplaceApi, marketplaceErrorKey, useMarketplaceCatalog, useMarketplaceInstall, useMarketplaceStatus, type MarketplaceEntry } from '@/lib/marketplace';
import { useStoreDate } from '@/lib/store-time';
import { usePluginDialogLayout } from '@/lib/plugin-dialog';
import { Search, Shield } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { PluginMark } from './PluginMark';
import { Button } from '@/components/ui/button';
import { PluginTrustLabel } from './PluginTrust';
import { PluginUpload, PluginInstallPreview } from './PluginUpload';
import { PluginRecovery } from './PluginRecovery';
import { isPluginPaused } from '@/lib/plugin-runtime-state';
import { PluginLifecycle } from './PluginLifecycle';
import { pluginUploadApi, type PluginUploadPreview, type PluginUploadOperation } from '@/lib/plugin-upload';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

function MarketplaceCard({ entry, testSigningMode }: { entry: MarketplaceEntry; testSigningMode: boolean }) {
  const locale = useLocale(), t = useT(), c = (key: PluginLabel) => pluginMessage(locale, key);
  const text = (key: string) => t('merchant.plugins.marketplace.' + key);
  const mutation = useMarketplaceInstall();
  const dialogLayout = usePluginDialogLayout('install');
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [preview, setPreview] = useState<PluginUploadPreview | null>(null), [operation, setOperation] = useState<PluginUploadOperation | null>(null);
  const submitting = useRef(false);
  const versions = [...entry.versions].sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  const latest = versions[0];
  const candidate = versions.find(version => version.compatible);
  const action = entry.installedVersion ? entry.updateAvailable ? candidate : undefined : candidate;
  const secondary = Boolean(entry.installedVersion) || !action;
  async function inspect() {
    if (!action || submitting.current) return;
    submitting.current = true; setBusy(true); setOpen(true); setError(''); setPreview(null); setOperation(null);
    try { setPreview(await marketplaceApi.preview(entry.id, action.version)); }
    catch (cause) { setError(text(marketplaceErrorKey(cause))); }
    finally { submitting.current = false; setBusy(false); }
  }
  async function install() {
    if (!preview || submitting.current) return;
    submitting.current = true; setBusy(true); setError('');
    try {
      await mutation.mutateAsync({ pluginId: entry.id, version: preview.package.version, previewToken: preview.previewToken, confirmMigrations: preview.migrationPlan.changesDatabase, progress: setOperation });
      setOpen(false);
    } catch (cause) { setError(text(marketplaceErrorKey(cause))); }
    finally { submitting.current = false; setBusy(false); }
  }
  const capabilities = entry.declaredCapabilities?.filter(key => pluginCapabilityLabel(locale, key)) ?? [];
  return <article aria-label={entry.name} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-ground p-4 [overflow-wrap:anywhere] transition-colors focus-within:border-foreground/50 hover:border-foreground/30 sm:p-5">
    <header className="flex items-center gap-3">
      <PluginMark kind={capabilities[0]} />
      <div className="min-w-0">
        <h2 className="text-base font-semibold leading-snug tracking-tight">{entry.name}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">{text('publisher')} {entry.publisherId}</p>
      </div>
    </header>
    {entry.description && <p className="leading-relaxed text-muted-foreground">{entry.description}</p>}
    <div className="mt-auto space-y-2 text-xs">
      {capabilities.length > 0 && <p className="font-medium" title={text('declaredCapabilities')}>
        {capabilities.map(key => pluginCapabilityLabel(locale, key)).join(' · ')}
      </p>}
      {entry.installedVersion && <p className={entry.updateAvailable ? 'text-attention' : 'text-muted-foreground'}>
        {pluginMessage(locale, entry.updateAvailable ? 'marketUpdate' : 'marketInstalled', { version: entry.installedVersion })}
      </p>}
      {latest && !latest.compatible && <p className="text-attention">{c('marketIncompatible')} ({latest.minApiVersion})</p>}
    </div>
    <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
      <div className="space-y-1 text-xs text-muted-foreground">
        {latest && <p>{c('latest')} <span className="font-mono text-foreground">{latest.version}</span></p>}
        <p className="flex items-center gap-1"><Shield aria-hidden="true" size={13} />{text('verifiedAtInstall')}</p>
      </div>
      <Button size="sm" variant={secondary ? 'outline' : 'default'} className={secondary ? 'bg-ground disabled:text-faint disabled:opacity-100' : 'disabled:bg-raised disabled:text-faint disabled:opacity-100'} disabled={busy || !action} onClick={() => void inspect()}>{busy ? text('installing') : action ? `${text(entry.updateAvailable ? 'update' : 'install')}${action === latest ? '' : ` ${action.version}`}` : text(entry.installedVersion ? 'installed' : 'incompatible')}</Button>
    </footer>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}><DialogContent {...dialogLayout} showCloseButton={false}><DialogHeader className="text-left"><DialogTitle className="text-[15px]">{busy && operation ? c('installing') : c('confirm')}</DialogTitle><DialogDescription>{entry.name}</DialogDescription></DialogHeader>{error && <p role="alert">{error}</p>}{preview && !operation && <PluginInstallPreview preview={preview} testSigningMode={testSigningMode} />}{busy && <p role="status">{operation ? pluginMessage(locale, 'progress', { name: entry.name, count: operation.committedPrefix }) : text('loading')}</p>}<div className="flex justify-end gap-2"><Button variant="outline" className="bg-ground" disabled={busy} onClick={() => setOpen(false)}>{t('common.actions.cancel')}</Button><Button disabled={busy || !preview || !preview.compatibility.compatible} onClick={() => void install()}>{c('confirm')}</Button></div></DialogContent></Dialog>
  </article>;
}

function MarketplaceCatalog({ items, testSigningMode }: { items: MarketplaceEntry[]; testSigningMode: boolean }) {
  const t = useT(), locale = useLocale();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  const options = [...new Set(items.flatMap(item => item.declaredCapabilities ?? []))]
    .filter(key => pluginCapabilityLabel(locale, key));
  const selected = options.length > 1 && options.includes(filter) ? filter : '';
  const term = query.trim().toLowerCase();
  const results = items.filter(item => {
    if (selected && !item.declaredCapabilities?.includes(selected)) return false;
    const labels = item.declaredCapabilities?.map(key => pluginCapabilityLabel(locale, key)) ?? [];
    return !term || [item.name, item.slug, item.publisherId, item.description, ...labels]
      .some(field => field?.toLowerCase().includes(term));
  });

  return <>
    <div className="flex flex-wrap items-center gap-3">
      <label className="relative min-w-0 flex-1 basis-56">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" className="h-10 bg-ground pl-9" value={query} onChange={event => setQuery(event.target.value)}
          aria-label={t('common.actions.search')} placeholder={t('common.actions.search')} />
      </label>
      {options.length > 1 && <select className="h-10 max-w-full rounded-md border border-input bg-ground px-3 focus-visible:outline-ring"
        aria-label={pluginMessage(locale, 'capabilities')} value={selected} onChange={event => setFilter(event.target.value)}>
        <option value="">{t('common.labels.all')}</option>
        {options.map(key => <option key={key} value={key}>{pluginCapabilityLabel(locale, key)}</option>)}
      </select>}
    </div>
    {results.length ? <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))] gap-4">
      {results.map(entry => <MarketplaceCard key={entry.id} entry={entry} testSigningMode={testSigningMode} />)}
    </div> : <div className="space-y-3 rounded-lg border border-dashed border-border py-12 text-center">
      <p role="status" className="text-muted-foreground">{t('common.empty.noResults')}</p>
      <Button variant="outline" onClick={() => { setQuery(''); setFilter(''); }}>{t('common.actions.reset')}</Button>
    </div>}
  </>;
}

export function PluginsManager() {
  const locale = useLocale(), t = useT(), { timezone } = useStoreDate();
  const c = (key: PluginLabel) => pluginMessage(locale, key);
  const active = useInstalledPlugins('active'), removed = useInstalledPlugins('removed');
  const status = useMarketplaceStatus(), catalog = useMarketplaceCatalog(status.data?.configured === true);
  const recovery = useQuery({ queryKey: ['plugin-recovery'], queryFn: pluginUploadApi.recovery, refetchInterval: 10_000 });
  const [view, setView] = useState('installed');
  useEffect(() => {
    const read = () => { const tab = new URLSearchParams(window.location.search).get('tab'); setView(tab === 'market' || tab === 'removed' ? tab : 'installed'); };
    read(); window.addEventListener('popstate', read); return () => window.removeEventListener('popstate', read);
  }, []);
  const pick = (tab: string) => { setView(tab); const url = new URL(window.location.href); url.searchParams.set('tab', tab); window.history.replaceState(null, '', url); };
  const selected = view === 'removed' ? removed : active;
  return <section className={`mx-auto min-w-0 max-w-[1120px] space-y-4 px-4 pb-12 text-[13px] sm:px-8 ${status.data?.testSigningMode ? 'pt-0' : 'pt-16 min-[769px]:pt-10'}`}>
    <header className="flex flex-wrap items-start justify-between gap-3"><div className="space-y-1.5"><h1 className="text-[26px] font-semibold tracking-[-0.025em]">{c('title')}</h1><p className="text-muted-foreground">{c('intro')}</p></div><PluginUpload testSigningMode={status.data?.testSigningMode === true} /></header>
    <PluginRecovery />
    <div role="tablist" aria-label={c('views')} className="flex gap-3 overflow-x-auto border-b sm:gap-5 border-border">{(['installed', 'market', 'removed'] as const).map(tab => {
      const count = tab === 'installed' ? active.data?.total : tab === 'removed' ? removed.data?.total : catalog.data?.items.length;
      return <button type="button" role="tab" key={tab} aria-label={c(tab)} aria-selected={tab === view} onClick={() => pick(tab)} className={`-mb-px flex h-10 shrink-0 items-center gap-1.5 border-b-[1.5px] font-medium focus-visible:outline-2 focus-visible:outline-ring ${tab === view ? 'border-foreground' : 'border-transparent text-faint'}`}>{c(tab)}{typeof count === 'number' && <span className="font-mono text-[11px] text-faint">{count}</span>}</button>;
    })}</div>
    {view === 'market' ? <section aria-label={c('market')} className="space-y-4">
      {status.isLoading || status.data?.configured && catalog.isLoading ? (
        <p role="status" className="py-10 text-center">{t('merchant.plugins.marketplace.loading')}</p>
      ) : status.error || catalog.error ? (
        <p role="alert" className="flex flex-wrap items-center justify-center gap-3 py-10">
          {t('merchant.plugins.marketplace.loadError')}
          <Button variant="outline" className="bg-ground" onClick={() => void (status.error ? status.refetch() : catalog.refetch())}>{t('common.actions.retry')}</Button>
        </p>
      ) : !status.data?.configured ? (
        <p className="py-10 text-center">{t('merchant.plugins.marketplace.notConfigured')}</p>
      ) : !catalog.data?.items.length ? (
        <p className="py-10 text-center">{c('empty')}</p>
      ) : <MarketplaceCatalog items={catalog.data.items} testSigningMode={status.data.testSigningMode} />}
      <p className="text-xs text-muted-foreground">{c('marketNote')}</p>
    </section> : <section aria-label={c(view === 'removed' ? 'removed' : 'installed')} className="overflow-hidden rounded-lg border border-border">
      {selected.isLoading ? <p role="status" className="p-4">{t('merchant.plugins.loading')}</p> : selected.error ? <p role="alert" className="p-4">{t('merchant.plugins.failedToLoadDetails')}<Button variant="outline" className="bg-ground" onClick={() => void selected.refetch()}>{t('common.actions.retry')}</Button></p> : !selected.data?.items.length ? <p className="p-4">{c('empty')}</p> : selected.data.items.map(plugin => {
        const paused = isPluginPaused(plugin.slug, Boolean(plugin.packageState?.code), recovery.data), needs = plugin.configRequired && !plugin.configReady;
        const state = paused ? 'paused' : plugin.enabled ? 'enabled' : needs ? 'needsConfig' : 'disabled';
        const href = `/${locale}/plugins/${encodeURIComponent(plugin.slug)}`;
        return <article aria-label={plugin.name} key={plugin.slug} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3.5 hover:bg-raised">
          <PluginMark compact kind={plugin.category} />
          <div className="min-w-0 flex-1 basis-[240px] space-y-[3px]"><div className="flex flex-wrap items-center gap-2">{view === 'removed' ? <h2 className="font-medium">{plugin.name}</h2> : <Link className="min-w-0 break-words font-medium" href={href}>{plugin.name}</Link>}{view !== 'removed' && status.data && <PluginTrustLabel compact plugin={plugin} testSigningMode={status.data.testSigningMode} />}</div><p className="break-words text-xs text-muted-foreground">{view === 'removed' ? pluginMessage(locale, 'removedAt', { time: plugin.deletedAt ? formatStoreTimestamp(plugin.deletedAt, timezone) : c('none') }) : <>{plugin.description} · <span className="font-mono">{plugin.version}</span></>}</p>{plugin.packageState?.code && <p role="alert" className="text-xs text-attention">{t(`merchant.plugins.lifecycle.${plugin.packageState.status === 'corrupt' ? 'packageCorrupt' : 'packageUnavailable'}`)}</p>}</div>
          {view !== 'removed' && <><span className={`inline-flex min-w-[120px] items-center gap-1.5 ${paused || needs && !plugin.enabled ? 'text-attention' : plugin.enabled ? 'text-foreground' : 'text-faint'}`}><span aria-hidden="true" className={`size-[7px] rounded-full border border-current ${state === 'enabled' ? 'bg-current' : 'bg-transparent'}`} />{c(state)}</span><Button asChild variant="outline" className="h-[30px] bg-ground" size="sm"><Link href={href}>{c(paused ? 'view' : needs ? 'configure' : 'manage')}</Link></Button></>}
          <PluginLifecycle plugin={plugin} />
        </article>;
      })}<p className="px-4 py-2.5 text-xs text-faint">{c(view === 'removed' ? 'removedNote' : 'listNote')}{view === 'removed' && ` · ${timezone}`}</p>
    </section>}
  </section>;
}
