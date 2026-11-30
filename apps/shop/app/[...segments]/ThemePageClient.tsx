/**
 * A page the active theme declares for itself: renders the component the
 * theme's manifest names for the path, handing it the storefront's config,
 * language, router and the path's segments.
 */

'use client';

import type { ComponentType } from 'react';
import { useShopTheme } from '@/lib/themes/provider';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { useT } from 'shared/src/i18n/react';
import type { ThemeOwnedPageProps } from 'shared/src/types/theme';

export default function ThemePageClient({ component, params }: { component: string; params: Record<string, string> }) {
  const { theme, config, isLoading } = useShopTheme();
  const nav = useLocalizedNavigation();
  const t = useT();

  // The theme runtime loads in the browser; until it has, there is nothing to render the page with.
  if (isLoading || !theme) return null;

  // The dictionary holds the storefront's pages too; the theme's own are looked up by the name it declared.
  const Page = (theme.components as unknown as Record<string, ComponentType<ThemeOwnedPageProps> | undefined>)[component];
  if (!Page) {
    const NotFound = theme.components.NotFound;
    if (!NotFound) return null;
    return <NotFound route="/" message={`This theme has no page "${component}"`} config={config} onGoHome={() => nav.push('/')} t={t} />;
  }

  return <Page config={config} locale={nav.locale} t={t} onNavigate={(path: string) => nav.push(path)} params={params} />;
}
