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
import { CoreCatalogFilters } from '@/components/core-catalog-filters';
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

export default async function Page({ params, searchParams }: Props & { searchParams: Promise<{ category?: string | string[]; inStock?: string | string[] }> }) {
  if (!isSelfHostedShop()) return <ProductsPageClient />;
  const [{ locale }, { category, inStock }] = await Promise.all([params, searchParams]);
  const theme = await getSelfHostedTheme(locale);
  if (!theme) return <ProductsPageClient />;
  const categoryId = typeof category === 'string' && category ? category : undefined;
  const options = theme.layout.pages.category;
  const columns = Number.isInteger(options.columns) && options.columns >= 2 && options.columns <= 5 ? options.columns : 4;
  const hasAnnouncement = theme.layout.pages.home.sections.some(section => section.type === 'announcement-bar');
  const topSections = categoryId ? theme.layout.slots['category.top'] : [];
  return <>
    {options.showFilters && <div className={hasAnnouncement ? 'pt-4' : 'pt-24'}>
      <CoreCatalogFilters key={`${categoryId ?? ''}:${inStock}`} locale={locale} category={categoryId} inStock={inStock === 'true'} />
    </div>}
    {topSections.length > 0 && <div className={!options.showFilters && !hasAnnouncement ? 'pt-24' : undefined}>
      <CoreThemeSections sections={topSections} locale={locale} />
    </div>}
    <div data-core-catalog-columns={columns}>
      <ProductsPageClient />
    </div>
    {categoryId && <CoreThemeSections sections={theme.layout.slots['category.bottom']} locale={locale} />}
  </>;
}
