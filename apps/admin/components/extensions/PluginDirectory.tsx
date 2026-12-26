'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  ArrowUpRight, BadgeCheck, CreditCard, Handshake, Mail, Package, Puzzle,
  Receipt, Search, SlidersHorizontal, Truck, Workflow,
} from 'lucide-react';
import { useLocale, useT } from 'shared/src/i18n/react';
import { pluginMessage, type PluginLabel } from 'shared/src/i18n/messages/admin-plugins';
import { usePluginDialogLayout } from '@/lib/plugin-dialog';
import { useAuthStore } from '@/lib/store';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';

export const panel = 'rounded-[20px] border border-border bg-ground';
export const states = ['enabled', 'needsConfig', 'disabled', 'paused'] as const;
export type DirectoryState = typeof states[number];
type Shortcut = { slug: string; name: string; category?: string; state: DirectoryState };

const icons = new Map<string, readonly [typeof Puzzle, string]>([
  ['payment', [CreditCard, 'bg-indigo-50 text-indigo-700']],
  ['tax', [Receipt, 'bg-orange-50 text-orange-700']],
  ['fulfillment', [Package, 'bg-teal-50 text-teal-700']],
  ['shipping', [Truck, 'bg-amber-50 text-amber-800']],
  ['notification', [Mail, 'bg-rose-50 text-rose-700']],
  ['identity', [BadgeCheck, 'bg-purple-50 text-purple-700']],
  ['integration', [Workflow, 'bg-blue-50 text-blue-700']],
  ['attribution', [Handshake, 'bg-emerald-50 text-emerald-700']],
] as const);

export function PluginIcon({ category }: { category?: string }) {
  const [Icon, color] = icons.get(category ?? '') ?? [Puzzle, 'bg-slate-100 text-slate-700'];
  return <span aria-hidden className={`flex size-[42px] shrink-0 items-center justify-center rounded-xl ${color}`}>
    <Icon size={23} />
  </span>;
}

export function PluginShortcuts({ items }: { items: Shortcut[] }) {
  const user = useAuthStore(state => state.user);
  const storageKey = user?.id ? 'admin:plugin-shortcuts:' + user.id : '';
  return <ShortcutPicker key={storageKey} storageKey={storageKey} items={items} />;
}

function ShortcutPicker({ items, storageKey }: { items: Shortcut[]; storageKey: string }) {
  const locale = useLocale(), t = useT();
  const c = (key: PluginLabel) => pluginMessage(locale, key);
  const dialogLayout = usePluginDialogLayout('confirm');
  const [pins, setPins] = useState<string[] | null>(null);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [temporary, setTemporary] = useState(false);
  useEffect(() => {
    if (!storageKey) return;
    try {
      const value: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (Array.isArray(value) && value.every(slug => typeof slug === 'string')) {
        setPins([...new Set<string>(value)].slice(0, 3));
      }
    } catch { /* Ignore unreadable preferences and use the current directory. */ }
  }, [storageKey]);
  const bySlug = new Map(items.map(item => [item.slug, item]));
  const selected = pins === null ? items.slice(0, 3) : pins.flatMap(slug => bySlug.get(slug) ?? []);
  function save() {
    if (!draft) return;
    const next = draft.filter(slug => bySlug.has(slug));
    setPins(next);
    try {
      if (storageKey) localStorage.setItem(storageKey, JSON.stringify(next));
      setTemporary(!storageKey);
    } catch { setTemporary(true); }
    setDraft(null);
  }
  return <section aria-label={c('shortcuts')} className="space-y-2">
    <Dialog open={draft !== null} onOpenChange={open => setDraft(open ? selected.map(item => item.slug) : null)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{c('shortcuts')}</h2>
        <DialogTrigger asChild>
          <Button variant="link" className="px-0 text-blue-600">{c('editShortcuts')}</Button>
        </DialogTrigger>
      </div>
      {temporary && <p role="status">{c('shortcutSession')}</p>}
      <div className="grid gap-3 md:grid-cols-3">
        {selected.map(item => <Link key={item.slug} href={`/${locale}/plugins/${encodeURIComponent(item.slug)}`}
          className={`${panel} flex min-w-0 items-center gap-3 p-[19px] hover:border-blue-300`}>
          <PluginIcon category={item.category} />
          <span className="min-w-0 flex-1 break-words"><strong className="font-semibold">{item.name}</strong>
            <span className="block text-xs text-muted-foreground">{c(item.state)}</span>
          </span>
          <ArrowUpRight aria-hidden size={16} className="shrink-0 text-muted-foreground" />
        </Link>)}
      </div>
      <DialogContent {...dialogLayout} closeLabel={t('common.actions.close')}>
        <DialogHeader><DialogTitle>{c('editShortcuts')}</DialogTitle><DialogDescription>{c('shortcutHint')}</DialogDescription></DialogHeader>
        <div className="divide-y divide-border">
          {draft && items.map(item => {
            const checked = draft.includes(item.slug);
            return <label key={item.slug} className="flex items-center gap-3 py-3">
              <input type="checkbox" checked={checked} disabled={!checked && draft.length >= 3}
                onChange={() => setDraft(checked ? draft.filter(slug => slug !== item.slug) : [...draft, item.slug])} />
              <span className="min-w-0 break-words">{item.name}</span>
            </label>;
          })}
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setDraft(null)}>{t('common.actions.cancel')}</Button>
          <Button onClick={save}>{c('saveShortcuts')}</Button>
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}

export const defaultFilters = { query: '', category: '', state: '', sort: 'catalog' };
type Filters = typeof defaultFilters;
const control = 'h-[37px] max-w-full rounded-[10px] border border-input bg-ground px-3 text-sm';

export function DirectoryFilters({ market, categories, needs, filters, onChange }: {
  market: boolean; categories: Map<string, string>; needs: number; filters: Filters; onChange: (filters: Filters) => void;
}) {
  const locale = useLocale(), c = (key: PluginLabel) => pluginMessage(locale, key);
  const options = [['', c('allCategories')], ...categories];
  const onlyNeeds = filters.state === 'needsConfig';
  return <div className={market ? panel + ' space-y-3 p-5' : ''}>
    <div className="flex flex-wrap items-center gap-2.5">
      <label className={`relative w-full ${market ? 'sm:max-w-[420px]' : 'sm:max-w-[300px]'}`}>
        <Search aria-hidden size={16} className="absolute left-3 top-2.5 text-muted-foreground" />
        <Input type="search" className={control + ' pl-9'} placeholder={c('searchPlugins')} aria-label={c('searchPlugins')}
          value={filters.query} onChange={e => onChange({ ...filters, query: e.target.value })} />
      </label>
      {market ? <select aria-label={c('sortBy')} className={control + ' sm:ml-auto'} value={filters.sort}
        onChange={e => onChange({ ...filters, sort: e.target.value })}>
        <option value="catalog">{c('sortCatalog')}</option><option value="name">{c('sortName')}</option>
      </select> : <>
        <select aria-label={c('category')} className={control} value={filters.category}
          onChange={e => onChange({ ...filters, category: e.target.value })}>
          {options.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
        <select aria-label={c('pluginStatus')} className={control} value={filters.state}
          onChange={e => onChange({ ...filters, state: e.target.value })}>
          <option value="">{c('allStates')}</option>
          {states.map(state => <option key={state} value={state}>{c(state)}</option>)}
        </select>
        <Button variant="outline" className={control + ' gap-2 aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-700 sm:ml-auto'}
          aria-pressed={onlyNeeds} onClick={() => onChange({ ...filters, state: onlyNeeds ? '' : 'needsConfig' })}>
          <SlidersHorizontal aria-hidden size={15} />{c('needsOnly')} ({needs})
        </Button>
      </>}
    </div>
    {market && <div className="flex flex-wrap gap-2">
      {options.map(([id, label]) => <Button key={id} variant="outline" aria-pressed={filters.category === id}
        className="rounded-full bg-ground aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-700"
        onClick={() => onChange({ ...filters, category: id })}>{label}</Button>)}
    </div>}
  </div>;
}
