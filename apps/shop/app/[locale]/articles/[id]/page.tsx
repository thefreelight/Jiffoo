/**
 * Article detail — one item of the theme's own article catalogue. The server
 * wrapper gives the page its own title, description and share card from the
 * feed the theme declares; the theme's ArticleDetailPage component renders
 * client-side.
 */
import type { Metadata } from 'next';
import { getServerStoreContext } from '@/lib/server-store-context';
import { resolvePublicOrigin } from '@/lib/server-api-url';
import { declaredDynamicPages } from '@/lib/seo/dynamic-pages';
import { generateDynamicItemMetadata } from '@/lib/seo/route-metadata';
import ArticleDetailClient from '../ArticleDetailClient';

interface Props {
  params: Promise<{ locale: string; id: string }>;
}

const LIST_PATH = '/articles';

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const [{ locale, id }, context, origin] = await Promise.all([
    params,
    getServerStoreContext({ cache: 'no-store' }),
    resolvePublicOrigin(),
  ]);
  // The declaration whose path starts with this route: `/articles/:id`.
  const page = declaredDynamicPages(context?.theme?.slug).find((candidate) => candidate.path.split('/:')[0] === LIST_PATH);
  const canonical = new URL(`/${locale}${LIST_PATH}/${encodeURIComponent(id)}`, origin).toString();
  if (!page) return { title: 'Article', robots: { index: false, follow: false }, alternates: { canonical } };
  return generateDynamicItemMetadata({ page, id, locale, context, origin, fallbackTitle: 'Article' });
}

export default async function Page({ params }: Props) {
  const { id } = await params;
  return <ArticleDetailClient articleId={id} />;
}
