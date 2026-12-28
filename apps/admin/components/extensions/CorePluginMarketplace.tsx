'use client';
import { useRef, useState } from 'react';
import { useLocale, useT } from 'shared/src/i18n/react';
import { ExtensionAvatar } from './ExtensionVisuals';
import { Input } from '@/components/ui/input';
import { Search, Shield } from 'lucide-react';
import {
  pluginMessages,
  pluginCapabilityLabel,
  pluginMessage,
  type PluginLabel,
} from 'shared/src/i18n/messages/admin-plugins';
import {
  marketplaceApi,
  marketplaceErrorKey,
  useMarketplaceCatalog,
  useMarketplaceInstall,
  useMarketplaceStatus,
  type MarketplaceEntry,
} from '@/lib/marketplace';
import { PluginInstallPreview } from './PluginUpload';
import type { PluginUploadPreview, PluginUploadOperation } from '@/lib/plugin-upload';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';

function useCorePluginLocale() {
  const locale = useLocale();
  return locale === 'zh-Hans' || locale === 'zh-Hant' ? locale : 'en';
}

function MarketplaceRow({ entry, testSigningMode }: { entry: MarketplaceEntry; testSigningMode: boolean }) {
  const locale = useCorePluginLocale(),
    t = useT(),
    c = (key: PluginLabel) => pluginMessage(locale, key);
  const messages = pluginMessages(locale).marketplace;
  const mutation = useMarketplaceInstall();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [preview, setPreview] = useState<PluginUploadPreview | null>(null),
    [operation, setOperation] = useState<PluginUploadOperation | null>(null);
  const submitting = useRef(false);
  const latest = [...entry.versions].sort((a, b) =>
    b.version.localeCompare(a.version, undefined, { numeric: true })
  )[0];
  const installed = latest?.version === entry.installedVersion;
  const secondary = Boolean(entry.installedVersion) || !latest?.compatible;
  async function inspect() {
    if (!latest || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setOpen(true);
    setError('');
    setPreview(null);
    setOperation(null);
    try {
      setPreview(await marketplaceApi.preview(entry.id, latest.version));
    } catch (cause) {
      const key = marketplaceErrorKey(cause);
      const message = messages[key as keyof typeof messages];
      setError(typeof message === 'string' ? message : messages.genericError);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  async function install() {
    if (!preview || submitting.current || !latest) return;
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      await mutation.mutateAsync({
        pluginId: entry.id,
        version: latest.version,
        previewToken: preview.previewToken,
        confirmMigrations: preview.migrationPlan.changesDatabase,
        progress: setOperation,
      });
      setOpen(false);
    } catch (cause) {
      const key = marketplaceErrorKey(cause);
      const message = messages[key as keyof typeof messages];
      setError(typeof message === 'string' ? message : messages.genericError);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  const capabilities = entry.declaredCapabilities?.filter((key) => pluginCapabilityLabel(locale, key)) ?? [];
  return (
    <article
      aria-label={entry.name}
      className="flex min-w-0 flex-col gap-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-[0_8px_30px_rgba(15,23,42,0.04)] [overflow-wrap:anywhere] transition hover:border-blue-200 hover:shadow-md"
    >
      <header className="flex items-center gap-3">
        <ExtensionAvatar
          kind="plugin"
          name={entry.name}
          slug={entry.slug}
          category={capabilities[0]}
          className="h-10 w-10 shrink-0"
        />
        <div className="min-w-0">
          <h3 className="text-base font-semibold tracking-tight text-slate-950">{entry.name}</h3>
          <p className="mt-1 text-xs text-slate-500">
            {messages.publisher} {entry.publisherId}
          </p>
        </div>
      </header>
      <p className="text-sm leading-6 text-slate-600">{entry.description}</p>
      <div className="mt-auto space-y-2 text-xs text-slate-600">
        {capabilities.length > 0 && (
          <p title={messages.declaredCapabilities}>
            {capabilities.map((key) => pluginCapabilityLabel(locale, key)).join(' · ')}
          </p>
        )}
        {entry.installedVersion && (
          <p className={entry.updateAvailable ? 'text-amber-800' : ''}>
            {pluginMessage(locale, entry.updateAvailable ? 'marketUpdate' : 'marketInstalled', {
              version: entry.installedVersion,
            })}
          </p>
        )}
        {latest && !latest.compatible && (
          <p className="text-amber-800">
            {c('marketIncompatible')} ({latest.minApiVersion})
          </p>
        )}
      </div>
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
        <div className="space-y-1 text-xs text-slate-500">
          {latest && (
            <p>
              {c('latest')} v{latest.version}
            </p>
          )}
          <p className="flex items-center gap-1">
            <Shield aria-hidden="true" size={14} />
            {messages.verifiedAtInstall}
          </p>
        </div>
        <Button
          size="sm"
          variant={secondary ? 'outline' : 'default'}
          className="h-9 rounded-lg px-5"
          disabled={busy || !latest?.compatible || installed}
          onClick={() => void inspect()}
        >
          {busy
            ? messages.installing
            : !latest?.compatible
            ? messages.incompatible
            : installed
            ? messages.installed
            : entry.updateAvailable
            ? messages.update
            : messages.install}
        </Button>
      </footer>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!busy) setOpen(value);
        }}
      >
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader className="text-left">
            <DialogTitle className="text-[15px]">{busy && operation ? c('installing') : c('confirm')}</DialogTitle>
            <DialogDescription>{entry.name}</DialogDescription>
          </DialogHeader>
          {error && <p role="alert">{error}</p>}
          {preview && !operation && <PluginInstallPreview preview={preview} testSigningMode={testSigningMode} />}
          {busy && (
            <p role="status">
              {operation
                ? pluginMessage(locale, 'progress', { name: entry.name, count: operation.committedPrefix })
                : messages.loading}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" className="bg-ground" disabled={busy} onClick={() => setOpen(false)}>
              {t('common.actions.cancel')}
            </Button>
            <Button
              disabled={busy || !preview || !preview.compatibility.compatible}
              onClick={() => void install()}
            >
              {c('confirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </article>
  );
}

export function CorePluginMarketplace() {
  const t = useT();
  const locale = useCorePluginLocale();
  const [query, setQuery] = useState('');
  const status = useMarketplaceStatus();
  const catalog = useMarketplaceCatalog(status.data?.configured === true);
  const messages = pluginMessages(locale).marketplace;
  if (status.isLoading || catalog.isLoading) return <p role="status">{messages.loading}</p>;
  if (status.error || catalog.error)
    return (
      <p role="alert">
        {messages.loadError}{' '}
        <Button variant="outline" onClick={() => void (status.error ? status.refetch() : catalog.refetch())}>
          {t('common.actions.retry')}
        </Button>
      </p>
    );
  if (!status.data?.configured) return <p>{messages.notConfigured}</p>;
  if (!catalog.data?.items.length) return <p>{messages.empty}</p>;
  const term = query.trim().toLowerCase();
  const entries = catalog.data.items.filter((item) =>
    [
      item.name,
      item.slug,
      item.publisherId,
      item.description,
      ...(item.declaredCapabilities ?? []).map((key) => pluginCapabilityLabel(locale, key)),
    ].some((field) => field?.toLowerCase().includes(term))
  );
  return (
    <section aria-label={messages.title} className="space-y-5">
      <div className="relative">
        <Search aria-hidden="true" className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
        <Input
          type="search"
          aria-label={t('common.actions.search')}
          placeholder={t('common.actions.search')}
          className="h-11 rounded-lg border-slate-200 bg-white pl-11"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {entries.length ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-4">
          {entries.map((entry) => (
            <MarketplaceRow key={entry.id} entry={entry} testSigningMode={status.data.testSigningMode} />
          ))}
        </div>
      ) : (
        <div className="space-y-3 py-10 text-center">
          <p role="status">{t('common.empty.noResults')}</p>
          <Button variant="outline" onClick={() => setQuery('')}>
            {t('common.actions.reset')}
          </Button>
        </div>
      )}
    </section>
  );
}
