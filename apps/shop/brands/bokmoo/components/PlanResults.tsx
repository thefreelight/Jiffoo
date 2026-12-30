'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { formatPrice } from '@/lib/price';
import { localePath, type ShopLocale } from '@/lib/locale';
import { filterLocalPlans, type LocalPlan } from '../lib/plans';
import { pickCopy } from '../site';
import { CatalogView } from './CatalogView';
import { PlanFacts } from './PlanFacts';

const pageSize = 12;
type Props = { plans: LocalPlan[]; locale: ShopLocale; currency: string };
const subscribe = () => () => undefined;
const clientSnapshot = () => true;
const serverSnapshot = () => false;

export function PlanResultsLoading({ locale }: { locale: ShopLocale }) {
  return <p role="status" aria-busy="true">{pickCopy(locale, {
    en: 'Loading plans…', hans: '正在加载套餐…', hant: '正在載入套餐…',
  })}</p>;
}

export function PlanResults(props: Props) {
  // Browser and server ICU data can disagree on region labels and search matches.
  // Hydrate the same placeholder before rendering locale-dependent results.
  const hydrated = useSyncExternalStore(subscribe, clientSnapshot, serverSnapshot);
  return hydrated ? <InteractivePlanResults {...props} /> : <PlanResultsLoading locale={props.locale} />;
}

function InteractivePlanResults({ plans, locale, currency }: Props) {
  const params = useSearchParams();
  const query = params.get('q')?.trim().slice(0, 100) ?? '';
  const destination = params.get('destination')?.trim().slice(0, 8) ?? '';
  const matches = filterLocalPlans(plans, query, destination, locale);
  const pageCount = Math.max(1, Math.ceil(matches.length / pageSize));
  const requestedPage = Number(params.get('page') ?? '1');
  const page = Math.min(pageCount, Math.max(1, Number.isSafeInteger(requestedPage) ? requestedPage : 1));
  const path = localePath(locale, '/plans');
  const copy = {
    viewAll: pickCopy(locale, { en: 'View all plans', hans: '查看全部套餐', hant: '查看全部套餐' }),
    search: pickCopy(locale, { en: 'Search destinations', hans: '搜索目的地', hant: '搜尋目的地' }),
    next: pickCopy(locale, { en: 'Next page', hans: '下一页', hant: '下一頁' }),
    previous: pickCopy(locale, { en: 'Previous page', hans: '上一页', hant: '上一頁' }),
  };
  function pageHref(number: number) {
    const search = new URLSearchParams();
    if (query) search.set('q', query);
    if (destination) search.set('destination', destination);
    search.set('page', String(number));
    return path + '?' + search.toString();
  }

  return <>
    <form action={path} method="get" role="search" aria-label={copy.search}
      className="mb-6 flex flex-wrap items-end gap-3 rounded-lg border border-line p-4">
      <label className="min-w-48 flex-1 text-sm" htmlFor="bokmoo-plan-query">
        {pickCopy(locale, { en: 'Country or region', hans: '国家或地区', hant: '國家或地區' })}
        <input id="bokmoo-plan-query" key={query} type="search" name="q" maxLength={100} defaultValue={query}
          className="mt-2 block w-full rounded-md border border-line bg-canvas px-3 py-2" />
      </label>
      <button type="submit" className="min-h-10 rounded-md bg-action px-4 text-action-ink">{copy.search}</button>
      {(query || destination) && <Link className="px-3 py-2 underline" href={path}>{copy.viewAll}</Link>}
    </form>
    {(query || destination) && <p className="mb-3" role="status">
      {pickCopy(locale, { en: 'Results for', hans: '搜索结果', hant: '搜尋結果' })}: {query || destination}
    </p>}
    {matches.length ? <CatalogView locale={locale}>
      <div data-catalog-results className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {matches.slice((page - 1) * pageSize, page * pageSize).map(plan =>
          <article key={plan.id} className="rounded-lg border border-line p-4">
            <h2 className="font-semibold"><Link href={localePath(locale, '/products/' + encodeURIComponent(plan.slug))}
              className="hover:underline">{plan.name}</Link></h2>
            <PlanFacts facts={plan.facts} locale={locale} />
            <p className="tabular-nums">{formatPrice(plan.price, locale, currency)}</p>
          </article>)}
      </div>
    </CatalogView> : <p className="rounded-lg border border-line p-5">
      {pickCopy(locale, { en: 'No matching local plans are available.', hans: '暂无符合条件的本地套餐。', hant: '暫無符合條件的本地套餐。' })}
    </p>}
    {pageCount > 1 && <nav aria-label={pickCopy(locale, { en: 'Plan pages', hans: '套餐分页', hant: '套餐分頁' })}
      className="mt-6 flex flex-wrap items-center gap-4">
      {page > 1 && <Link href={pageHref(page - 1)} className="underline">{copy.previous}</Link>}
      <span>{page} / {pageCount}</span>
      {page < pageCount && <Link href={pageHref(page + 1)} className="underline">{copy.next}</Link>}
    </nav>}
  </>;
}
