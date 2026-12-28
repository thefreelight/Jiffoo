'use client';

import { useState, type ReactNode } from 'react';
import { LayoutGrid, List } from 'lucide-react';
import type { ShopLocale } from '@/lib/locale';
import { pickCopy } from '../site';

export function CatalogView({ locale, children }: { locale: ShopLocale; children: ReactNode }) {
  const [view, setView] = useState<'grid' | 'list'>('grid');
  return <div data-bokmoo-catalog-view={view}>
    <div className="bm-catalog-view-controls" role="group" aria-label={pickCopy(locale, { en: 'Catalog view', hans: '商品展示方式', hant: '商品展示方式' })}>
      <button type="button" aria-pressed={view === 'grid'} onClick={() => setView('grid')}>
        <LayoutGrid size={16} aria-hidden="true" /> {pickCopy(locale, { en: 'Grid', hans: '网格', hant: '網格' })}
      </button>
      <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>
        <List size={16} aria-hidden="true" /> {pickCopy(locale, { en: 'List', hans: '列表', hant: '列表' })}
      </button>
    </div>
    {children}
  </div>;
}
