'use client';

import { ShoppingBag } from 'lucide-react';
import { defaultFilters, DirectoryFilters, panel, PluginIcon, PluginShortcuts, states, type DirectoryState } from './PluginDirectory';
import Link from 'next/link';
import { formatStoreTimestamp } from 'shared/store-time';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useLocale, useT } from 'shared/src/i18n/react';
import { pluginCategoryLabel, pluginCapabilityLabel, pluginMessage, type PluginLabel } from 'shared/src/i18n/messages/admin-plugins';
import { useInstalledPlugins } from '@/lib/hooks/use-api';
import { marketplaceApi, marketplaceErrorKey, useMarketplaceCatalog, useMarketplaceInstall, useMarketplaceStatus, type MarketplaceEntry } from '@/lib/marketplace';
import { useStoreDate } from '@/lib/store-time';
import { usePluginDialogLayout } from '@/lib/plugin-dialog';
import { Button } from '@/components/ui/button';
import { PluginTrustLabel } from './PluginTrust';
import { PluginUpload, PluginInstallPreview } from './PluginUpload';
import { PluginRecovery } from './PluginRecovery';
import { isPluginPaused } from '@/lib/plugin-runtime-state';
import { PluginLifecycle } from './PluginLifecycle';
import { pluginUploadApi, type PluginUploadPreview, type PluginUploadOperation } from '@/lib/plugin-upload';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

function MarketplaceCard({ entry, category, testSigningMode }: { entry: MarketplaceEntry; category: string; testSigningMode: boolean }) {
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
  return <article aria-label={entry.name} className={`${panel} flex min-w-0 flex-col gap-4 break-words p-5`}>
    <div className="flex items-center gap-3">
      <PluginIcon category={category} />
      <div className="min-w-0">
        <h2 className="text-base font-semibold">{entry.name}</h2>
        <p className="text-xs text-muted-foreground">{text('publisher')} {entry.publisherId} · {pluginCapabilityLabel(locale, category) ?? c('otherCategory')}</p>
      </div>
    </div>
    <p className="flex-1 leading-6 text-muted-foreground">{entry.description}</p>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 space-y-1 text-xs text-muted-foreground">
        <p>{latest && `${c('latest')} ${latest.version} · `}<span>{text('verifiedAtInstall')}</span></p>
        {entry.installedVersion && <p>{pluginMessage(locale, entry.updateAvailable ? 'marketUpdate' : 'marketInstalled', { version: entry.installedVersion })}</p>}
        {latest && !latest.compatible && <p className="text-attention">{c('marketIncompatible')} ({latest.minApiVersion})</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" className="rounded-[10px] bg-ground" disabled={busy || !action} onClick={() => void inspect()}>
          {busy ? text('installing') : action ? `${text(entry.updateAvailable ? 'update' : 'install')}${action === latest ? '' : ` ${action.version}`}` : text(entry.installedVersion ? 'installed' : 'incompatible')}
        </Button>
        {entry.installedVersion && <Button asChild size="sm" className="rounded-[10px] bg-blue-600 text-white hover:bg-blue-700">
          <Link href={`/${locale}/plugins/${encodeURIComponent(entry.slug)}`}>{c('manage')}</Link>
        </Button>}
      </div>
    </div>
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}><DialogContent {...dialogLayout} showCloseButton={false}><DialogHeader className="text-left"><DialogTitle className="text-[15px]">{busy && operation ? c('installing') : c('confirm')}</DialogTitle><DialogDescription>{entry.name}</DialogDescription></DialogHeader>{error && <p role="alert">{error}</p>}{preview && !operation && <PluginInstallPreview preview={preview} testSigningMode={testSigningMode} />}{busy && <p role="status">{operation ? pluginMessage(locale, 'progress', { name: entry.name, count: operation.committedPrefix }) : text('loading')}</p>}<div className="flex justify-end gap-2"><Button variant="outline" className="bg-ground" disabled={busy} onClick={() => setOpen(false)}>{t('common.actions.cancel')}</Button><Button disabled={busy || !preview || !preview.compatibility.compatible} onClick={() => void install()}>{c('confirm')}</Button></div></DialogContent></Dialog>
  </article>;
}

export function PluginsManager() {
  const locale = useLocale(), t = useT(), { timezone } = useStoreDate();
  const c = (key: PluginLabel) => pluginMessage(locale, key);
  const active = useInstalledPlugins('active'), removed = useInstalledPlugins('removed');
  const status = useMarketplaceStatus(), catalog = useMarketplaceCatalog(status.data?.configured === true);
  const recovery = useQuery({ queryKey: ['plugin-recovery'], queryFn: pluginUploadApi.recovery, refetchInterval: 10_000 });
  const [view, setView] = useState('installed');
  const [filters, setFilters] = useState(defaultFilters);
  useEffect(() => {
    const read = () => { setFilters(defaultFilters); const tab = new URLSearchParams(window.location.search).get('tab'); setView(tab === 'market' || tab === 'removed' ? tab : 'installed'); };
    read(); window.addEventListener('popstate', read); return () => window.removeEventListener('popstate', read);
  }, []);
  const pick = (tab: string) => { setFilters(defaultFilters); setView(tab); const url = new URL(window.location.href); url.searchParams.set('tab', tab); window.history.replaceState(null, '', url); };
  const selected = view === 'removed' ? removed : active;
  const market = view === 'market', installed = view === 'installed';
  const categories = new Map<string, string>();
  const query = filters.query.trim().toLowerCase();
  const matches = (item: { name: string; slug: string; description?: string }, category: string) =>
    (!categories.has(filters.category) || filters.category === category) &&
    [item.name, item.slug, item.description, categories.get(category)].some(value => value?.toLowerCase().includes(query));

  const rows = (selected.data?.items ?? []).map(plugin => {
    const paused = isPluginPaused(plugin.slug, Boolean(plugin.packageState?.code), recovery.data);
    const needs = plugin.configRequired && !plugin.configReady;
    const state: DirectoryState = paused ? 'paused' : plugin.enabled ? 'enabled' : needs ? 'needsConfig' : 'disabled';
    const label = pluginCategoryLabel(locale, plugin.category ?? '');
    const category = label && plugin.category ? plugin.category : 'other';
    if (installed) categories.set(category, label ?? c('otherCategory'));
    return { plugin, name: plugin.name, slug: plugin.slug, category, state, needs };
  });
  const visible = installed ? rows.filter(row => matches(row.plugin, row.category) && (!filters.state || filters.state === row.state)) : rows;
  const needsCount = rows.filter(row => row.state === 'needsConfig').length;
  const shownCounts = states.map(state => ({ state, count: visible.filter(row => row.state === state).length }));
  const installedCategories = new Map(rows.filter(row => row.category !== 'other').map(row => [row.slug, row.category]));
  const cards = (market ? catalog.data?.items ?? [] : []).map(entry => {
    const known = installedCategories.get(entry.slug);
    const category = known ?? entry.declaredCapabilities?.find(key => pluginCapabilityLabel(locale, key)) ?? 'other';
    categories.set(category, pluginCapabilityLabel(locale, category) ?? c('otherCategory'));
    return { entry, category };
  }).filter(({ entry, category }) => matches(entry, category))
    .sort(({ entry: a }, { entry: b }) => filters.sort === 'name' ? a.name.localeCompare(b.name, locale) : Number(!!a.installedVersion) - Number(!!b.installedVersion));

  const loading = market ? status.isLoading || status.data?.configured && catalog.isLoading : selected.isLoading;
  const source = market ? (status.error ? status : catalog) : selected;
  const failed = source.error ? source : null;
  // Reconcile against the unfiltered list so search or status changes never discard a valid choice.
  const missingCategory = Boolean(filters.category && !categories.has(filters.category) && !loading && !failed);
  useEffect(() => {
    if (missingCategory) setFilters(current => ({ ...current, category: '' }));
  }, [missingCategory]);
  const empty = market ? !catalog.data?.items.length : !rows.length;
  const columns = 'lg:grid lg:grid-cols-12 lg:items-center lg:gap-4';
  return <section className={`mx-auto min-w-0 max-w-[1120px] space-y-5 px-4 pb-12 text-sm sm:px-7 ${status.data?.testSigningMode ? 'pt-0' : 'pt-16 min-[769px]:pt-10'}`}>
    <header className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-[23px] font-semibold tracking-tight">{c(market ? 'marketTitle' : installed ? 'installedTitle' : 'removed')}</h1>
      {installed && <Button onClick={() => pick('market')} className="h-[37px] gap-2 rounded-[10px] bg-blue-600 text-white hover:bg-blue-700">
        <ShoppingBag aria-hidden size={16} />{c('browseMarket')}
      </Button>}
      {market && status.data?.configured && catalog.data && !failed && <span className="rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">{c('marketReady')}</span>}
    </header>
    <PluginRecovery />
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div role="tablist" aria-label={c('views')} className="flex flex-wrap gap-3 sm:gap-5">
        {(['installed', 'market', 'removed'] as const).map(tab => {
          const count = tab === 'installed' ? active.data?.total : tab === 'removed' ? removed.data?.total : catalog.data?.items.length;
          return <button type="button" role="tab" key={tab} aria-label={c(tab)} aria-selected={tab === view} onClick={() => pick(tab)}
            className="flex h-9 items-center gap-1.5 border-b-2 border-transparent text-[13px] font-medium text-muted-foreground aria-selected:border-blue-600 aria-selected:text-blue-600">
            {c(tab)}{typeof count === 'number' && <span className="font-mono text-[11px]">{count}</span>}
          </button>;
        })}
      </div>
      {installed && <PluginUpload testSigningMode={status.data?.testSigningMode === true} />}
    </div>
    <section className="space-y-4" aria-label={c(market ? 'market' : installed ? 'installed' : 'removed')}>
      {loading ? <p role="status" className="p-4">{t(market ? 'merchant.plugins.marketplace.loading' : 'merchant.plugins.loading')}</p>
        : failed ? <p role="alert" className="p-4">
          {t(market ? 'merchant.plugins.marketplace.loadError' : 'merchant.plugins.failedToLoadDetails')}
          <Button variant="outline" onClick={() => void failed.refetch()}>{t('common.actions.retry')}</Button>
        </p>
        : market && !status.data?.configured ? <p className="p-4">{t('merchant.plugins.marketplace.notConfigured')}</p>
        : empty ? <p className={panel + ' p-6'}>{c('empty')}</p> : <>
          {installed && <PluginShortcuts items={rows} />}
          {(market || installed) && <DirectoryFilters market={market} categories={categories} filters={filters} onChange={setFilters}
            needs={needsCount} />}
          {!(market ? cards : visible).length ? <div className={panel + ' p-6 text-center'}>
            <span role="status">{c('noMatches')}</span>
            <Button variant="link" className="text-blue-600" onClick={() => setFilters(defaultFilters)}>{c('clearFilters')}</Button>
          </div> : market ? <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {cards.map(({ entry, category }) => <MarketplaceCard key={entry.id} entry={entry} category={category} testSigningMode={status.data?.testSigningMode === true} />)}
          </div> : <div className={panel + ' divide-y divide-border overflow-hidden'}>
            {installed && <div className={`${columns} hidden min-h-11 bg-raised px-5 text-xs text-muted-foreground`}>
              <span className="col-span-5">{c('title')}</span><span className="col-span-2">{c('category')}</span>
              <span>{c('version')}</span><span className="col-span-2">{c('pluginStatus')}</span>
              <span className="col-span-2 text-right">{c('pluginActions')}</span>
            </div>}
            {visible.map(({ plugin, state, needs, category }) => {
              const href = `/${locale}/plugins/${encodeURIComponent(plugin.slug)}`;
              const badge = state === 'enabled' ? 'bg-emerald-50 text-emerald-700' : state === 'disabled' ? 'bg-slate-100 text-slate-600' : 'bg-amber-50 text-amber-800';
              return <article aria-label={plugin.name} key={plugin.slug} className={`flex min-h-[74px] flex-wrap items-center gap-3 px-5 py-3 hover:bg-raised ${installed ? columns : ''}`}>
                <div className="flex min-w-0 flex-1 basis-full items-center lg:col-span-5 gap-3 sm:basis-[240px]">
                  <PluginIcon category={category} />
                  <div className="min-w-0 space-y-1 break-words">
                    <div className="flex flex-wrap items-center gap-2">
                      {installed ? <Link className="min-w-0 font-semibold hover:underline" href={href}>{plugin.name}</Link> : <h2 className="font-semibold">{plugin.name}</h2>}
                      {installed && status.data && <PluginTrustLabel compact plugin={plugin} testSigningMode={status.data.testSigningMode} />}
                    </div>
                    <p className="text-xs text-muted-foreground">{installed ? plugin.description : pluginMessage(locale, 'removedAt', { time: plugin.deletedAt ? formatStoreTimestamp(plugin.deletedAt, timezone) : c('none') })}</p>
                    {plugin.packageState?.code && <p role="alert" className="text-xs text-attention">{t(`merchant.plugins.lifecycle.${plugin.packageState.status === 'corrupt' ? 'packageCorrupt' : 'packageUnavailable'}`)}</p>}
                  </div>
                </div>
                {installed && <>
                  <span className="min-w-0 break-words lg:col-span-2">{categories.get(category)}</span>
                  <span className="min-w-0 break-words font-mono text-xs text-muted-foreground">{plugin.version}</span>
                  <span className={`inline-flex items-center gap-2 justify-self-start rounded-full lg:col-span-2 px-3 py-1 text-xs font-medium ${badge}`}>
                    <span aria-hidden className="size-[7px] shrink-0 rounded-full bg-current" />{c(state)}
                  </span>
                </>}
                <div className="ml-auto flex items-center justify-end gap-1 lg:col-span-2">
                  {installed && <Button asChild variant="outline" className="h-[33px] rounded-[10px] border-blue-100 bg-blue-50 text-blue-700" size="sm">
                    <Link href={href}>{c(state === 'paused' ? 'view' : needs ? 'configure' : 'manage')}</Link>
                  </Button>}
                  <PluginLifecycle plugin={plugin} />
                </div>
              </article>;
            })}
            {installed && <footer className="flex flex-wrap justify-between gap-3 px-5 py-3 text-xs text-muted-foreground">
              <span>{pluginMessage(locale, 'pluginCount', { count: visible.length })}</span>
              <span>{shownCounts.filter(item => item.count).map(item => `${c(item.state)} ${item.count}`).join(' · ')}</span>
            </footer>}
          </div>}
        </>}
      <p className="text-xs text-muted-foreground">{c(market ? 'marketNote' : installed ? 'listNote' : 'removedNote')}{view === 'removed' && ` · ${timezone}`}</p>
    </section>
  </section>;
}
