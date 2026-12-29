import Link from 'next/link';
import { categories, messages, products, requireLocale } from '@/lib/catalog';
import { localePath } from '@/lib/locale';
import { ProductGrid } from '@/components/product-grid';
import { Pagination } from '@/components/pagination';
import { CatalogControls } from '@/components/catalog-controls';
import { readCatalogQuery, catalogFilters } from '@/lib/catalog-query';
import { getShopTheme } from '@/lib/theme';
import { renderStorefrontPage } from '@/components/storefront-page';

export default async function ProductsPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { locale, context } = await requireLocale((await params).locale);
  const paramsValue = await searchParams;
  const query = readCatalogQuery(paramsValue);
  const page = Math.max(1, query.page);
  const [catalog, groups, theme] = await Promise.all([products(locale, page, undefined, 12, catalogFilters(query)), categories(locale), getShopTheme(locale)]);
  const path = `${localePath(locale, '/products')}?${new URLSearchParams(Object.entries(paramsValue).filter((entry): entry is [string, string] => entry[1] !== undefined))}`;
  const t = messages(locale);
  const heading = <>
      <h1 className="text-[26px] font-semibold tracking-tight md:text-[32px]">{t.catalog.title}</h1>
      <p className="mb-7 mt-2 text-subtle">{t.shop.count.replace('{count}', String(catalog?.total ?? 0))}</p>
    </>;
  const controls = <CatalogControls locale={locale} groups={groups} total={catalog?.total ?? 0} showFilters={theme?.layout.pages.category.showFilters ?? false} />;
  const navigation = groups.length ? <nav aria-label={t.navigation.categories} className="mb-5 flex flex-wrap gap-2">
    {groups.map((group) => <Link key={group.id} href={localePath(locale, `/categories/${encodeURIComponent(group.slug)}`)}
      className="inline-flex min-h-10 items-center gap-2 rounded-md border border-line px-3 text-sm hover:bg-highlight">
      {group.name}<span className="text-subtle">{group.productCount}</span>
    </Link>)}
  </nav> : undefined;
  const primary = <>
      <ProductGrid items={catalog?.items ?? []} locale={locale} currency={context.currency} columns={theme?.layout.pages.category.columns} catalogResults />
      <Pagination page={page} totalPages={catalog?.totalPages ?? 0} path={path} locale={locale} />
    </>;
  return renderStorefrontPage({ kind: 'catalog', locale, heading, navigation, controls, primary, hasResults: !!catalog?.items.length },
    <main className="mx-auto max-w-7xl px-4 py-10 md:px-8">{heading}{controls}{primary}</main>);
}
