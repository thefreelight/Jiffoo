/**
 * Products Page for Shop Application
 *
 * Server wrapper with the page's search metadata; the listing itself is the
 * client ProductsPageClient. Without this the route carried the bare brand
 * title and no canonical, although it is the store's catalog page.
 */

import type { Metadata } from 'next';
import { getServerStoreContext } from '@/lib/server-store-context';
import { resolvePublicOrigin } from '@/lib/server-api-url';
import { generateThemePageMetadata } from '@/lib/seo/theme-page-copy';
import ProductsPageClient from './ProductsPageClient';
import { CoreThemeSections } from '@/components/core-theme-sections';
import { getSelfHostedTheme } from '@/lib/self-hosted-theme';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';

interface Props {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const [{ locale }, context, origin] = await Promise.all([
    params,
    getServerStoreContext({ cache: 'no-store' }),
    resolvePublicOrigin(),
  ]);
  return generateThemePageMetadata({ route: 'products', locale, context, origin });
}

export default async function Page({ params, searchParams }: Props & { searchParams: Promise<{ category?: string | string[] }> }) {
  if (!isSelfHostedShop()) return <ProductsPageClient />;
  const [{ locale }, { category }] = await Promise.all([params, searchParams]);
  const theme = typeof category === 'string' && category ? await getSelfHostedTheme(locale) : null;
  return <>
    {theme && <CoreThemeSections sections={theme.layout.slots['category.top']} locale={locale} />}
    <ProductsPageClient />
    {theme && <CoreThemeSections sections={theme.layout.slots['category.bottom']} locale={locale} />}
  </>;
}
