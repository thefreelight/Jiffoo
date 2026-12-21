/**
 * Root Layout for Shop Application
 *
 * Provides the base HTML structure and global providers.
 * Language-specific content is handled by the [locale] layout.
 */

import type { Metadata, Viewport } from 'next';
import '@/styles/globals.css';
import { Providers } from './providers';
import { DevTools } from '@/components/dev-tools';
import { ServiceWorkerRegister } from '@/components/service-worker-register';
import { PwaInstallBanner } from '@/components/pwa-install-banner';
import { getServerStoreContext } from '@/lib/server-store-context';
import { NOINDEX_DIRECTIVE, storefrontIsNoindex } from '@/lib/seo/indexing';
import { ogLocale, resolveSocialImagePath } from '@/lib/seo/public-page-metadata';
import { AppEmbedInjector } from '@/lib/theme-pack/app-embed-injector';
import { resolvePublicOrigin } from '@/lib/server-api-url';
import { generateThemeStyles } from '@/lib/theme-runtime';
import { documentLocale } from '@/lib/storefront-locale';
import { isTrafficCollectionEnabled } from '@/lib/traffic-server';
import { StorefrontTracker } from '@/components/storefront-tracker';
import { storefrontPluginScripts } from '@/lib/storefront-plugin-scripts';
import { StorefrontPluginScripts } from '@/components/storefront-plugin-scripts';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';
import { getSelfHostedTheme, selfHostedThemeCss } from '@/lib/self-hosted-theme';

/**
 * Viewport configuration for PWA support
 * Separated from metadata as per Next.js 14 best practices
 */
type MetadataThemeConfig = {
  brand?: {
    name?: string;
    primaryColor?: string;
  };
  site?: {
    eyebrow?: string;
    headline?: string;
    subheadline?: string;
  };
};

function resolveThemeConfig(
  context: Awaited<ReturnType<typeof getServerStoreContext>>,
): MetadataThemeConfig | null {
  if (!context?.theme?.config || typeof context.theme.config !== 'object') {
    return null;
  }

  return context.theme.config as MetadataThemeConfig;
}

function resolveBrandName(
  context: Awaited<ReturnType<typeof getServerStoreContext>>,
  themeConfig: MetadataThemeConfig | null,
): string {
  const brandName = themeConfig?.brand?.name?.trim();
  if (brandName) {
    return brandName;
  }

  const storeName = context?.storeName?.trim();
  if (storeName) {
    return storeName;
  }

  return 'Jiffoo Mall';
}

function resolveMetadataDescription(
  brandName: string,
  themeConfig: MetadataThemeConfig | null,
): string {
  return (
    themeConfig?.site?.subheadline?.trim() ||
    themeConfig?.site?.headline?.trim() ||
    themeConfig?.site?.eyebrow?.trim() ||
    `A self-hosted commerce storefront for ${brandName}.`
  );
}

function resolveThemeColor(themeConfig: MetadataThemeConfig | null): string {
  return themeConfig?.brand?.primaryColor?.trim() || '#3b82f6';
}

export async function generateViewport(): Promise<Viewport> {
  const context = await getServerStoreContext({ cache: 'no-store' });
  const themeConfig = resolveThemeConfig(context);

  return {
    width: 'device-width',
    initialScale: 1,
    maximumScale: 5,
    userScalable: true,
    themeColor: resolveThemeColor(themeConfig),
  };
}

export async function generateMetadata(): Promise<Metadata> {
  const context = await getServerStoreContext({ cache: 'no-store' });
  const themeConfig = resolveThemeConfig(context);
  const brandName = resolveBrandName(context, themeConfig);
  const description = resolveMetadataDescription(brandName, themeConfig);
  const publicOrigin = await resolvePublicOrigin();
  const metadataBase = new URL(publicOrigin);
  // The Bokmoo brand family (main storefront + esim.bokmoo.com route-planner
  // theme) shares the bokmoo favicon/social icon set.
  const isBokmoo = context?.theme?.slug === 'bokmoo' || context?.theme?.slug === 'esim';
  const socialImagePath = resolveSocialImagePath(context?.theme?.slug);
  const socialImageUrl = new URL(socialImagePath, metadataBase).toString();
  // The page's language, so a translated page does not announce itself as en_US.
  const locale = await documentLocale();

  return {
    metadataBase,
    title: {
      default: brandName,
      template: `%s | ${brandName}`,
    },
    description,
    // No keywords (search engines ignore them) and no framework author: the
    // merchant's pages are not written by "Jiffoo Team".
    openGraph: {
      type: 'website',
      locale: ogLocale(locale),
      url: publicOrigin,
      title: brandName,
      description,
      siteName: brandName,
      images: [
        {
          url: socialImageUrl,
          width: 512,
          height: 512,
          alt: brandName,
        },
      ],
    },
    twitter: {
      card: 'summary_large_image',
      title: brandName,
      description,
      images: [socialImageUrl],
    },
    robots: storefrontIsNoindex()
      ? NOINDEX_DIRECTIVE
      : {
          index: true,
          follow: true,
          googleBot: {
            index: true,
            follow: true,
            'max-video-preview': -1,
            'max-image-preview': 'large',
            'max-snippet': -1,
          },
        },
    manifest: isBokmoo ? '/bokmoo-manifest.json' : '/manifest.json',
    icons: {
      icon: isBokmoo ? '/bokmoo-favicon.ico' : '/favicon.ico',
      shortcut: isBokmoo ? '/bokmoo-favicon-16x16.png' : '/favicon-16x16.png',
      apple: isBokmoo ? '/bokmoo-apple-touch-icon.png' : '/apple-touch-icon.png',
    },
    other: {
      'apple-mobile-web-app-capable': 'yes',
      'apple-mobile-web-app-status-bar-style': 'black-translucent',
      'mobile-web-app-capable': 'yes',
      'apple-mobile-web-app-title': brandName,
    },
  };
}

/**
 * Runtime assertion to verify CSS doesn't contain dangerous patterns
 * This is a defense-in-depth measure - styles should already be sanitized
 * by generateThemeStyles, but this provides an additional safety check.
 */
function assertSafeCSS(css: string): boolean {
  if (!css) return true;

  // Check for patterns that should never appear in sanitized CSS
  const dangerousPatterns = [
    /<\/style/i,
    /<script/i,
    /javascript:/i,
    /expression\s*\(/i,
    /@import/i,
    /vbscript:/i,
    /data:text\/html/i,
  ];

  const hasDanger = dangerousPatterns.some(pattern => pattern.test(css));

  if (hasDanger) {
    console.error('[Security] Dangerous pattern detected in theme CSS - styles will not be rendered');
    return false;
  }

  return true;
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Fetch store context (theme, settings); the traffic switch and the plugins' scripts are
  // asked in parallel so neither counting page views nor carrying a script adds to the page's
  // own latency.
  const trafficSwitch = isTrafficCollectionEnabled();
  const pluginScripts = storefrontPluginScripts();
  const context = await getServerStoreContext();
  const trafficEnabled = await trafficSwitch;
  const scripts = await pluginScripts;
  // The page's language: the root layout is the only place <html lang> can be set.
  const locale = await documentLocale();
  const coreTheme = isSelfHostedShop() ? await getSelfHostedTheme(locale).catch((error: unknown) => {
    console.error('[Core theme]', error);
    return null;
  }) : null;

  // Generate dynamic theme styles ONLY for builtin themes
  // For installed Theme Packs, the client-side ThemePackProvider will handle CSS injection
  // This avoids style conflicts and hydration mismatches
  const isInstalledTheme = context?.theme?.pluginSlug ||
    (context?.theme?.slug && context.theme.slug !== 'default');

  /**
   * SECURITY: Theme styles are sanitized via generateThemeStyles() to prevent XSS
   *
   * The generateThemeStyles function applies the following sanitization:
   * 1. validateThemeConfig() - First-level validation for dangerous patterns
   * 2. sanitizeColorValue() - Validates hex, rgb/rgba, hsl/hsla, named colors
   * 3. sanitizeFontFamily() - Validates font family names, blocks special chars
   * 4. sanitizeCSSLength() - Validates length values with safe units
   *
   * All values use an allowlist approach - only safe patterns are permitted.
   * Values containing XSS vectors (</style>, <script>, javascript:, etc.) are rejected.
   *
   * Defense in depth: assertSafeCSS() provides an additional runtime check below.
   */
  const themeStyles = coreTheme ? selfHostedThemeCss(coreTheme) : (!isInstalledTheme && context?.theme)
    ? generateThemeStyles(context.theme)
    : '';

  // Defense in depth: Runtime assertion to verify CSS is safe
  // This should never fail if generateThemeStyles is working correctly
  const isSafeCSS = assertSafeCSS(themeStyles);

  // Exposes the active theme slug to CSS (e.g. bokmoo's body[data-theme]
  // rules) without leaking theme globals onto other storefronts.
  const activeThemeSlug = typeof context?.theme?.slug === 'string' && context.theme.slug
    ? context.theme.slug
    : undefined;

  return (
    <html lang={locale} suppressHydrationWarning>
      <body className="font-sans antialiased" data-theme={activeThemeSlug}>
        {/*
          SECURITY: Only inject theme styles if they pass safety checks
          - themeStyles are already sanitized by generateThemeStyles()
          - isSafeCSS provides defense-in-depth runtime validation
          - dangerouslySetInnerHTML is safe here due to multi-layer sanitization
        */}
        {themeStyles && isSafeCSS && (
          <style id="theme-styles" dangerouslySetInnerHTML={{ __html: themeStyles }} />
        )}
        <script
          id="esbuild-name-helper"
          dangerouslySetInnerHTML={{
            __html:
              'var __name=window.__name||function(target,value){try{Object.defineProperty(target,"name",{value:value,configurable:true})}catch(error){}return target};window.__name=__name;',
          }}
        />
        <Providers>{children}</Providers>
        <ServiceWorkerRegister />
        {trafficEnabled ? <StorefrontTracker /> : null}
        <StorefrontPluginScripts scripts={scripts} />
        <PwaInstallBanner />
        <AppEmbedInjector position="body-end" />
        <DevTools />
      </body>
    </html>
  );
}
