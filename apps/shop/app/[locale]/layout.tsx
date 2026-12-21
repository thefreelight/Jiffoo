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
import Link from 'next/link';
import { getSelfHostedTheme } from '@/lib/self-hosted-theme';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';
import { coreThemeHref } from '@/lib/core-theme-layout';
import { CoreThemeSections } from '@/components/core-theme-sections';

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
  const coreTheme = isSelfHostedShop() ? await getSelfHostedTheme(locale) : null;
  const announcements = coreTheme?.layout.pages.home.sections.filter(section => section.type === 'announcement-bar') ?? [];
  const columns = coreTheme?.layout.footer.columns ?? [];
  const coreThemeShell = coreTheme ? {
    header: coreTheme.layout.header,
    announcement: announcements.length ? <div className="pt-20"><CoreThemeSections sections={announcements} locale={locale} /></div> : undefined,
    footer: columns.length ? <footer className="bg-[var(--shop-extras-footer-bg)] text-[var(--shop-extras-footer-text)]">
      <div className="mx-auto grid max-w-7xl gap-6 px-4 py-10 sm:grid-cols-2 lg:grid-cols-4">
        {columns.map((column, index) => <div key={index}>
          <h2 className="font-semibold">{column.title}</h2>
          <p className="whitespace-pre-wrap">{column.text}</p>
          <ul>{column.links.map((item, linkIndex) => {
            const href = coreThemeHref(locale, item.href);
            return href ? <li key={linkIndex}><Link href={href}>{item.label}</Link></li> : null;
          })}</ul>
        </div>)}
      </div>
    </footer> : undefined,
  } : undefined;

  return (
    <LocaleProviders
      locale={locale as Locale}
      initialContext={initialContext}
      initialActiveTheme={initialActiveTheme}
      serverActiveTheme={serverActiveTheme}
      coreThemeShell={coreThemeShell}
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

