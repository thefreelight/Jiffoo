'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { pluginPageLabels, pluginShopPath, type PageDeclarations } from 'shared/src/plugin-pages/labels';
import type { ShopLocale } from '@/lib/locale';
import { DropdownMenuItem } from './ui/dropdown-menu';

export function PluginNavigation({ locale, placement, menu = false, onNavigate }: { locale: ShopLocale; placement: 'header-nav' | 'account-menu' | 'footer'; menu?: boolean; onNavigate?: () => void }) {
  const [plugins, setPlugins] = useState<PageDeclarations>([]);
  useEffect(() => {
    let disposed = false;
    let revision = 0;
    const controller = new AbortController();
    async function read() {
      const current = ++revision;
      try {
        const response = await fetch('/bff/plugin-pages', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
        if (!response.ok) throw new Error('Unavailable');
        const result = await response.json();
        if (!disposed && current === revision) setPlugins(result.data);
      } catch { if (!disposed && current === revision) setPlugins([]); }
    }
    void read();
    const timer = setInterval(() => void read(), 30_000);
    window.addEventListener('focus', read);
    return () => { disposed = true; controller.abort(); clearInterval(timer); window.removeEventListener('focus', read); };
  }, []);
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
