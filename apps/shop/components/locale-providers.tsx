/**
 * The providers every localized page renders inside: the storefront's
 * messages for the locale, the theme's translated copy, and the themed
 * layout (theme pack, store context, header, page, footer).
 *
 * The locale layout wraps its routes in it. The root catch-all — a theme's
 * declared pages, kept outside the locale segment so that an undeclared path
 * is answered with a real 404 before anything streams — wraps itself in it.
 */

import { Suspense } from 'react';
import { getMessages, type Locale } from 'shared/src/i18n';
import { I18nProvider } from 'shared/src/i18n/react';
import { ConditionalLayout } from '@/components/conditional-layout';
import type { StoreContext } from '@/lib/store-context';
import type { ActiveTheme } from '@/lib/theme-pack/types';
import { PageTracker } from '@/components/page-tracker';
import { Toaster } from '@/components/ui/toaster';
import { OfflineDetector } from '@/components/offline-detector';
import { SkipToMain } from '@/components/skip-to-main';
import { ThemeMessagesRegistrar } from '@/components/theme-messages-registrar';
import { DocumentLanguage } from '@/components/document-language';
import { getThemeMessages } from '@/lib/theme-i18n-server';

export async function LocaleProviders({
  locale,
  initialContext,
  initialActiveTheme,
  children,
}: {
  locale: Locale;
  /** Server-fetched store context, so the subtree renders during SSR instead of gating on the client fetch. */
  initialContext: StoreContext | null;
  /** Server-pinned active theme (deployment `THEME_SLUG_PIN`); null on unpinned workers. */
  initialActiveTheme: ActiveTheme | null;
  children: React.ReactNode;
}) {
  // Store Localization (i18n) plugin overrides for the active theme. Null when the plugin is disabled or
  // unreachable — the theme's built-in copy then renders exactly as before.
  const themeMessages = await getThemeMessages(locale);

  return (
    <I18nProvider locale={locale} messages={getMessages(locale, 'shop')}>
      <ThemeMessagesRegistrar locale={locale} messages={themeMessages}>
        <Suspense fallback={<div className="min-h-screen" />}>
          <DocumentLanguage locale={locale} />
          <SkipToMain />
          <OfflineDetector position="top" />
          <PageTracker />
          <ConditionalLayout initialContext={initialContext} initialActiveTheme={initialActiveTheme}>{children}</ConditionalLayout>
          <Toaster />
        </Suspense>
      </ThemeMessagesRegistrar>
    </I18nProvider>
  );
}
