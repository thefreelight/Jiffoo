/**
 * Article detail — renders the theme's ArticleDetailPage component for one
 * item of its article catalogue.
 */

'use client';

import { useShopTheme } from '@/lib/themes/provider';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { useT } from 'shared/src/i18n/react';

export default function ArticleDetailClient({ articleId }: { articleId: string }) {
  const { theme, config } = useShopTheme();
  const nav = useLocalizedNavigation();
  const t = useT();
  const ArticleDetailPage = theme?.components?.ArticleDetailPage;

  if (!ArticleDetailPage) {
    const NotFound = theme?.components?.NotFound;
    if (!NotFound) return null;
    return <NotFound route="/articles" message="This theme has no article page" config={config} onGoHome={() => nav.push('/')} t={t} />;
  }

  return <ArticleDetailPage config={config} locale={nav.locale} t={t} articleId={articleId} onNavigate={(path: string) => nav.push(path)} />;
}
