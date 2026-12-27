'use client';
import { useT } from 'shared/src/i18n/react';
import Link from 'next/link';
import { useState, useEffect } from 'react';
import { useAuthStore } from '@/lib/store';
import type { PluginMetaWithState } from '@/lib/types';
import { localizeExtensionName } from '@/lib/extension-catalog-zh';
import { ExtensionAvatar } from './ExtensionVisuals';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export function InstalledDirectory({ plugins, locale, total = plugins.length }: { plugins: PluginMetaWithState[]; locale: string; total?: number }) {
  const user = useAuthStore((s) => s.user);
  const storage = user?.id ? 'plugin-shortcuts:' + user.id : '';
  const [q, search] = useState(''),
    [filter, setFilter] = useState('all');
  const [pins, setPins] = useState<string[] | null>(null),
    [draft, edit] = useState<string[] | null>(null);
  useEffect(() => {
    setPins(null);
    if (storage)
      try {
        const value = JSON.parse(localStorage.getItem(storage) ?? 'null');
        if (Array.isArray(value) && value.every((x) => typeof x === 'string')) setPins(value.slice(0, 3));
      } catch {}
  }, [storage]);
  const t=useT();
  const zh = locale.startsWith('zh');
  const title = (p: PluginMetaWithState) =>
    p.slug === 'creator-crm' && zh ? '达人管理' : localizeExtensionName(p.slug, p.name || p.slug, locale);
  const link = (p: PluginMetaWithState) => '/' + locale + '/plugins/' + encodeURIComponent(p.slug);
  const status = (p: PluginMetaWithState) =>
    p.enabled ? 'enabled' : p.configRequired && !p.configReady ? 'config' : 'disabled';
  const labels:Record<string,string>={all:t('merchant.plugins.allStates'),enabled:t('merchant.plugins.enabledState'),config:t('merchant.plugins.needsSetup'),disabled:t('merchant.plugins.disabledState')};
  const chosen =
    pins === null ? plugins.slice(0, 3) : pins.flatMap((slug) => plugins.filter((p) => p.slug === slug));
  const rows = plugins.filter(
    (p) =>
      (filter === 'all' || filter === status(p)) &&
      [title(p), p.slug, p.description].some((v) => v?.toLowerCase().includes(q.trim().toLowerCase())),
  );
  const icon = (p: PluginMetaWithState) => (
    <ExtensionAvatar slug={p.slug} kind="plugin" name={title(p)} className="h-[42px] w-[42px] shrink-0" />
  );
  return (
    <section className="space-y-4 text-sm">
      <div className="flex items-center justify-between">
        <h3 className="font-semibold">{t('merchant.plugins.shortcuts')}</h3>
        <Button variant="link" onClick={() => edit(chosen.map((p) => p.slug))}>
          {t('merchant.plugins.editShortcuts')}
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {chosen.map((p) => (
          <Link
            className="flex min-w-0 items-center gap-3 rounded-2xl border bg-white p-4 hover:border-blue-300"
            key={p.slug}
            href={link(p)}
          >
            {icon(p)}
            <b className="truncate">{title(p)}</b>
            <span className="ml-auto text-slate-500">↗</span>
          </Link>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Input
          type="search"
          value={q}
          className="max-w-xs bg-white"
          onChange={(e) => search(e.target.value)}
          placeholder={t('merchant.plugins.findPlugin')}
        />
        <select
          aria-label={labels.all}
          className="rounded-lg border bg-white px-3"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        >
          {Object.entries(labels).map(([key, v]) => (
            <option key={key} value={key}>
              {v}
            </option>
          ))}
        </select>
        <output aria-live="polite" className="ml-auto text-sm tabular-nums text-slate-500">
          {q.trim() || filter !== 'all' || rows.length !== total ? rows.length + ' / ' : ''}{total}
        </output>
      </div>
      <div className="divide-y overflow-hidden rounded-2xl border bg-white">
        {rows.map((p) => (
          <Link
            key={p.slug}
            href={link(p)}
            className="flex min-h-[74px] items-center gap-3 px-4 py-3 hover:bg-slate-50"
          >
            {icon(p)}
            <div className="min-w-0 flex-1">
              <b className="block truncate">{title(p)}</b>
              <p className="truncate text-xs text-slate-500">{p.description || p.slug}</p>
            </div>
            <span className="hidden w-24 text-slate-500 sm:block">{p.version}</span>
            <span
              className={
                'rounded-full px-3 py-1 text-xs ' +
                (p.enabled
                  ? 'bg-emerald-50 text-emerald-700'
                  : status(p) === 'config'
                    ? 'bg-amber-50 text-amber-800'
                    : 'bg-slate-100 text-slate-600')
              }
            >
              {labels[status(p)]}
            </span>
            <span className="hidden rounded-lg bg-blue-50 px-3 py-2 text-blue-700 sm:block">
              {t('merchant.plugins.manageEntry')}
            </span>
          </Link>
        ))}
        {!rows.length && <p className="p-6 text-center">{t('merchant.plugins.noPlugins')}</p>}
      </div>
      <Dialog
        open={!!draft}
        onOpenChange={(v) => {
          if (!v) edit(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('merchant.plugins.pickThree')}</DialogTitle>
          </DialogHeader>
          <div className="max-h-[55vh] overflow-auto">
            {plugins.map((p) => (
              <label key={p.slug} className="block py-2">
                <input
                  type="checkbox"
                  className="mr-2"
                  checked={draft?.includes(p.slug) ?? false}
                  disabled={draft?.length === 3 && !draft.includes(p.slug)}
                  onChange={(e) =>
                    edit(
                      e.target.checked
                        ? [...(draft ?? []), p.slug]
                        : draft?.filter((x) => x !== p.slug) ?? [],
                    )
                  }
                />
                {title(p)}
              </label>
            ))}
          </div>
          <Button
            onClick={() => {
              setPins(draft);
              if (storage)
                try {
                  localStorage.setItem(storage, JSON.stringify(draft));
                } catch {}
              edit(null);
            }}
          >
            {t('merchant.plugins.savePins')}
          </Button>
        </DialogContent>
      </Dialog>
    </section>
  );
}
