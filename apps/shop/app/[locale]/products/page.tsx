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

export default function Page() {
  return <ProductsPageClient />;
}
