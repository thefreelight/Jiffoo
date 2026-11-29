/**
 * Articles page — renders the theme's own article catalogue component
 * (ArticlesPage). The theme reads its feed itself; the host only supplies
 * config, locale and navigation.
 */

'use client';

import { useShopTheme } from '@/lib/themes/provider';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { useT } from 'shared/src/i18n/react';

export default function ArticlesPageClient() {
  const { theme, config } = useShopTheme();
  const nav = useLocalizedNavigation();
  const t = useT();
  const ArticlesPage = theme?.components?.ArticlesPage;

  if (!ArticlesPage) {
    const NotFound = theme?.components?.NotFound;
    if (!NotFound) return null;
    return <NotFound route="/articles" message="This theme has no articles page" config={config} onGoHome={() => nav.push('/')} t={t} />;
  }

  return <ArticlesPage config={config} locale={nav.locale} t={t} onNavigate={(path: string) => nav.push(path)} />;
}
