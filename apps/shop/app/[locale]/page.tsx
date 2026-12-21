/**
 * Home Page for Shop Application
 *
 * Server component that emits page-level SEO metadata (title, description,
 * canonical, hreflang, OG, JSON-LD) and renders the theme-provided home
 * template via the client HomePageClient.
 */

import type { Metadata } from 'next';
import { getServerStoreContext } from '@/lib/server-store-context';
import { resolvePublicOrigin } from '@/lib/server-api-url';
import { homeStructuredData, resolveSocialImagePath } from '@/lib/seo/public-page-metadata';
import { fetchSeoBrandProfile } from '@/lib/seo/plugin-overrides';
import { getDeclaredThemeOrganization } from '@/lib/themes/theme-seo';
import { storeLocales } from '@/lib/store-locales';
import {
  generateThemePageMetadata,
  resolveBrandName,
  resolveThemePageCopy,
} from '@/lib/seo/theme-page-copy';
import HomePageClient from './HomePageClient';
import { CoreThemeSections } from '@/components/core-theme-sections';
import { getSelfHostedTheme } from '@/lib/self-hosted-theme';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';

interface HomePageProps {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: HomePageProps): Promise<Metadata> {
  const [{ locale }, context, origin] = await Promise.all([
    params,
    getServerStoreContext({ cache: 'no-store' }),
    resolvePublicOrigin(),
  ]);
  return generateThemePageMetadata({ route: 'home', locale, context, origin });
}

export default async function HomePage({ params }: HomePageProps) {
  const { locale } = await params;
  const coreTheme = isSelfHostedShop() ? await getSelfHostedTheme(locale) : null;
  const context = await getServerStoreContext({ cache: 'no-store' });
  const brandName = resolveBrandName(context) || 'BOKMOO';
  const origin = await resolvePublicOrigin();
  const themeSlug = context?.theme?.slug;
  // The structured data describes what this storefront's home page actually is:
  // the store itself (logo, support address, profiles) and its search, in the page's language.
  const [copy, brandProfile] = await Promise.all([
    resolveThemePageCopy({ route: 'home', locale, brandName, themeSlug }),
    fetchSeoBrandProfile(origin),
  ]);
  const site = context?.theme?.config?.site;
  const supportEmail = typeof site?.supportEmail === 'string' ? site.supportEmail : undefined;
  const declared = getDeclaredThemeOrganization(themeSlug ?? null);
  const resolvedSameAs =
    brandProfile?.socialProfiles && brandProfile.socialProfiles.length > 0
      ? brandProfile.socialProfiles
      : declared?.sameAs;
  const structuredData = homeStructuredData({
    origin,
    brandName: brandProfile?.organizationName?.trim() || brandName,
    description: copy?.description,
    locale,
    organization: {
      businessType: brandProfile?.businessType,
      logo: brandProfile?.logoUrl || declared?.logo || resolveSocialImagePath(themeSlug),
      sameAs: resolvedSameAs,
      email: brandProfile?.supportEmail || declared?.email || supportEmail,
      telephone: brandProfile?.supportPhone,
      city: brandProfile?.city,
      country: brandProfile?.country,
      foundingYear: brandProfile?.foundingYear,
      languages: storeLocales(),
    },
  });
  return (
    <>
      {coreTheme ? <div className={coreTheme.layout.pages.home.sections.some(section => section.type === 'announcement-bar') ? undefined : 'pt-20'}>
        <CoreThemeSections sections={coreTheme.layout.pages.home.sections.filter(section => section.type !== 'announcement-bar')} locale={locale} currency={context?.currency} />
      </div> : <HomePageClient />}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: structuredData }} />
    </>
  );
}
