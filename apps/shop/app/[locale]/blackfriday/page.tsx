/**
 * A campaign's rules page — server wrapper for page-level SEO metadata, and the one place the sale's
 * words and the cards' prices come from: the promotion the store runs, read on each request.
 */
import type { Metadata } from 'next';
import { getServerStoreContext } from '@/lib/server-store-context';
import { resolvePublicOrigin } from '@/lib/server-api-url';
import { generateThemePageMetadata } from '@/lib/seo/theme-page-copy';
import BlackFridayPageClient from './BlackFridayPageClient';
import { campaignPage } from './cards';

interface Props { params: Promise<{ locale: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const [{ locale }, ctx, origin] = await Promise.all([params, getServerStoreContext({ cache: 'no-store' }), resolvePublicOrigin()]);
  return generateThemePageMetadata({ route: 'blackfriday', locale, context: ctx, origin });
}

export default async function Page({ params }: Props) {
  const { locale } = await params;
  const { cards, words } = await campaignPage(locale);
  return <BlackFridayPageClient cards={cards} words={words} />;
}
