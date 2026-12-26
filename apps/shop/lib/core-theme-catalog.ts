import { cache } from 'react';
import type { ApiResponse, PageResult } from 'shared';
import { buildServerApiUrl } from './server-api-url';

type Category = { id: string; slug: string; name: string };

export async function readCoreCatalog<T>(path: string, locale: string, filters: Record<string, string> = {}) {
  const url = new URL(await buildServerApiUrl(path));
  for (const [key, value] of Object.entries({ ...filters, locale })) url.searchParams.set(key, value);
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Core catalog returned ${response.status}`);
  const result = await response.json() as ApiResponse<T>;
  return result.success ? result.data : undefined;
}

export const getCoreCategories = cache(async (locale: string): Promise<Category[]> => {
  try {
    const categories: Category[] = [];
    let page = 1;
    for (;;) {
      const result = await readCoreCatalog<PageResult<Category>>('/products/categories', locale, { limit: '100', page: String(page) });
      if (!result?.items.length) return categories;
      categories.push(...result.items);
      if (page >= result.totalPages || result.items.length < 100) return categories;
      page++;
    }
  } catch (error) {
    console.error('[Core catalog categories]', error);
    return [];
  }
});
