/**
 * Articles page — a catalogue the theme feeds from its own data
 * (`x-jiffoo-seo.dynamicPages`). Server wrapper for the page metadata; the
 * theme's ArticlesPage component renders client-side.
 */
import type { Metadata } from 'next';
import { getServerStoreContext } from '@/lib/server-store-context';
import { resolvePublicOrigin } from '@/lib/server-api-url';
import { generateThemeRouteMetadata } from '@/lib/seo/route-metadata';
import ArticlesPageClient from './ArticlesPageClient';

interface Props {
  params: Promise<{ locale: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const [{ locale }, context, origin] = await Promise.all([
    params,
    getServerStoreContext({ cache: 'no-store' }),
    resolvePublicOrigin(),
  ]);
  return generateThemeRouteMetadata({
    route: 'articles',
    path: '/articles',
    locale,
    context,
    origin,
    fallback: { title: 'Articles', description: 'Every article on this site.' },
  });
}

export default function Page() {
  return <ArticlesPageClient />;
}
