import Form from 'next/form';
import Link from 'next/link';
import { getCoreCategories } from '@/lib/core-theme-catalog';

const labels = {
  en: { filters: 'Catalog filters', category: 'Category', all: 'All categories', stock: 'In stock only', apply: 'Apply filters', clear: 'Clear filters' },
  'zh-Hans': { filters: '商品筛选', category: '分类', all: '全部分类', stock: '仅显示有货', apply: '应用筛选', clear: '清除筛选' },
  'zh-Hant': { filters: '商品篩選', category: '分類', all: '全部分類', stock: '僅顯示有貨', apply: '套用篩選', clear: '清除篩選' },
};

export async function CoreCatalogFilters({ locale, category, inStock }: { locale: string; category?: string; inStock: boolean }) {
  const t = locale === 'zh-Hans' || locale === 'zh-Hant' ? labels[locale] : labels.en;
  const action = `/${locale}/products`;
  const categories = await getCoreCategories(locale);
  return (
    <details className="mx-auto max-w-7xl px-4">
      <summary className="w-fit cursor-pointer rounded border px-3 py-2">{t.filters}</summary>
      <Form action={action} className="mt-3 flex flex-wrap items-center gap-3" aria-label={t.filters}>
        <label className="flex items-center gap-2">{t.category}
          <select name="category" defaultValue={category ?? ''} className="rounded border bg-white p-2 dark:bg-slate-900">
            <option value="">{t.all}</option>
            {categories.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input name="inStock" value="true" type="checkbox" defaultChecked={inStock} />{t.stock}
        </label>
        <button type="submit" className="rounded border px-3 py-2">{t.apply}</button>
        <Link href={action} className="underline">{t.clear}</Link>
      </Form>
    </details>
  );
}
