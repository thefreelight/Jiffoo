'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { pluginPageLabels, pluginShopPath, type PageDeclarations } from 'shared/src/plugin-pages/labels';
import type { ShopLocale } from '@/lib/locale';
import { DropdownMenuItem } from './ui/dropdown-menu';

type Listener = (pages: PageDeclarations) => void;

// The placements share one live read per document, not a cache of page declarations.
const listeners = new Set<Listener>();
let inFlight: AbortController | undefined;
let stopWatching: (() => void) | undefined;

function invalidateRead() {
  const controller = inFlight;
  inFlight = undefined;
  controller?.abort();
}

async function readPages() {
  if (inFlight || !listeners.size) return;
  const controller = new AbortController();
  inFlight = controller;
  let declarations: PageDeclarations = [];
  try {
    const response = await fetch('/bff/plugin-pages', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
    if (response.ok) {
      const result = await response.json();
      if (Array.isArray(result.data)) declarations = result.data;
    }
  } catch { /* Clear visible links if the current read fails. */ }

  if (inFlight !== controller) return;
  inFlight = undefined;
  for (const listener of listeners) listener(declarations);
}

function refreshPages() {
  invalidateRead();
  void readPages();
}

function clearForIdentityChange() {
  invalidateRead();
  for (const listener of listeners) listener([]);
}

function subscribe(listener: Listener) {
  listeners.add(listener);
  if (!stopWatching) {
    const timer = window.setInterval(refreshPages, 30_000);
    window.addEventListener('focus', refreshPages);
    window.addEventListener('jiffoo:identity-changing', clearForIdentityChange);
    stopWatching = () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshPages);
      window.removeEventListener('jiffoo:identity-changing', clearForIdentityChange);
    };
  }
  void readPages();
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    // React can immediately re-subscribe during the development effect replay.
    queueMicrotask(() => {
      if (listeners.size) return;
      invalidateRead();
      stopWatching?.();
      stopWatching = undefined;
    });
  };
}

export function PluginNavigation({ locale, placement, menu = false, onNavigate }: { locale: ShopLocale; placement: 'header-nav' | 'account-menu' | 'footer'; menu?: boolean; onNavigate?: () => void }) {
  const [plugins, setPlugins] = useState<PageDeclarations>([]);
  useEffect(() => subscribe(setPlugins), []);
  const links = plugins.flatMap(plugin => plugin.pages.filter(page => page.placements?.includes(placement)).map(page => ({
    href: `/${locale}${pluginShopPath(plugin.slug, page.path)}`, title: page.title[locale],
  })));
  if (!links.length) return null;
  return <nav aria-label={pluginPageLabels[locale].navigation} className={menu ? 'grid gap-0 text-sm' : 'flex flex-wrap gap-3 text-sm'}>
    {links.map(link => menu
      ? <DropdownMenuItem key={link.href} asChild><Link href={link.href} onClick={onNavigate}>{link.title}</Link></DropdownMenuItem>
      : <Link key={link.href} href={link.href} onClick={onNavigate}>{link.title}</Link>)}
  </nav>;
}
