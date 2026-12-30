import { Suspense } from 'react';
import Link from 'next/link';
import { getStoreContext, type PageResult, type Product } from '@/lib/catalog';
import { withAvailability } from '@/lib/availability-boundary';
import { serverCoreResponse } from '@/lib/core-transport';
import { localePath, type ShopLocale } from '@/lib/locale';
import { catalogGroups, localPlans, planSearchPhrase, type CatalogGroup } from '../lib/plans';
import { pickCopy } from '../site';
import { PlanResults, PlanResultsLoading } from './PlanResults';

const groupLimit = 100;
async function readGroup(locale: ShopLocale, group: CatalogGroup) {
  // Core search has no stable pagination order. Every fixture group fits in one request.
  const query = new URLSearchParams({ locale, q: planSearchPhrase(group), limit: String(groupLimit), page: '1' });
  const response = await serverCoreResponse('/products/search?' + query);
  if (!response.ok) throw new Error('The Core plan catalog could not be read');
  const result = (await response.json()).data as PageResult<Product>;
  const { total, totalPages, page, items } = result;
  if (!Number.isSafeInteger(total) || total < 0 || total > groupLimit || page !== 1 ||
    totalPages !== Math.ceil(total / groupLimit) || items.length !== total ||
    new Set(items.map(product => product.id)).size !== total) {
    throw new Error('The Core plan catalog returned an incomplete group');
  }
  return localPlans(items, group);
}

export async function LocalPlanCatalog({ locale }: { locale: ShopLocale }) {
  const [groups, context] = await Promise.all([
    withAvailability(() => Promise.all(catalogGroups.map(group => readGroup(locale, group)))),
    getStoreContext(),
  ]);
  const plans = groups.flat().sort((a, b) => a.slug.localeCompare(b.slug, 'en'));
  if (new Set(plans.map(plan => plan.id)).size !== plans.length) {
    throw new Error('The Core plan catalog repeated a product across groups');
  }
  const title = pickCopy(locale, { en: 'Find your travel eSIM', hans: '查找旅行 eSIM 套餐', hant: '查找旅行 eSIM 套餐' });
  return <div className="bokmoo-brand bm-page">
    <div className="bm-page-content">
      <div className="bm-catalog-hero">
        <h1 className="bm-page-title">{title}</h1>
        <Link href={localePath(locale, '/products')} className="underline">
          {pickCopy(locale, { en: 'Browse all products', hans: '查看全部商品', hant: '查看全部商品' })}
        </Link>
      </div>
      <div className="bm-core-panel">
        <Suspense fallback={<PlanResultsLoading locale={locale} />}>
          <PlanResults plans={plans} locale={locale} currency={context.currency} />
        </Suspense>
      </div>
    </div>
  </div>;
}
