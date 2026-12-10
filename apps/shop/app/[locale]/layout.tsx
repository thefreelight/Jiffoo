/**
 * Locale Layout for Shop Application
 * 
 * Provides i18n context for all pages within the [locale] route segment.
 * Wraps children with I18nProvider containing locale-specific messages.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  isSupportedLocale,
  getMessages,
  type Locale,
  type LocaleLayoutProps,
} from 'shared/src/i18n';
import { getServerStoreContext } from '@/lib/server-store-context';
import { buildPinnedActiveTheme, buildServerActiveTheme } from '@/lib/theme-pin';
import { LocaleProviders } from '@/components/locale-providers';
import type { StoreContext } from '@/lib/store-context';
import { generateThemeDefaultMetadata } from '@/lib/seo/theme-page-copy';

interface Props extends Omit<LocaleLayoutProps, 'params'> {
  params: Promise<{ locale: string }>;
}

/**
 * Title and description for pages that set none of their own (the plans listing,
 * destinations, search, …). They come from the active theme's declared default in
 * the visitor's language; a theme without one keeps the root layout's metadata.
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  if (!isSupportedLocale(locale)) return {};

  let context: StoreContext | null = null;
  try {
    context = (await getServerStoreContext({ cache: 'no-store' })) as unknown as StoreContext | null;
  } catch {
    context = null;
  }
  return generateThemeDefaultMetadata({ locale, context });
}

export default async function LocaleLayout({ children, params }: Props) {
  const { locale } = await params;

  // Validate locale
  if (!isSupportedLocale(locale)) {
    notFound();
  }

  // Server-fetched store context: lets StoreContextProvider render the
  // subtree during SSR (crawlable content) instead of gating on the
  // client-side fetch. The client still refreshes after hydration.
  let initialContext: StoreContext | null = null;
  try {
    initialContext = (await getServerStoreContext({ cache: 'no-store' })) as unknown as StoreContext | null;
  } catch {
    initialContext = null;
  }

  // The active theme the page starts from. A deployment theme pin
  // (THEME_SLUG_PIN / THEME_VERSION_PIN) is authoritative; without one the
  // theme the store context names is handed over as the starting value, so
  // the browser does not first ask which theme is active.
  const serverActiveTheme = buildServerActiveTheme(initialContext);
  const initialActiveTheme = buildPinnedActiveTheme();

  return (
    <LocaleProviders
      locale={locale as Locale}
      initialContext={initialContext}
      initialActiveTheme={initialActiveTheme}
      serverActiveTheme={serverActiveTheme}
    >
      {children}
    </LocaleProviders>
  );
}

/**
 * Generate static params for all supported locales
 */
export function generateStaticParams() {
  return [{ locale: 'en' }, { locale: 'zh-Hant' }];
}

