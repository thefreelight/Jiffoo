/**
 * Clean generic campaign route (`/{locale}/sale`), sharing the live-promotion rules
 * and card pricing view with `/{locale}/blackfriday` so non-Black-Friday campaigns
 * (such as Double 12 or Year-End offers) have a seasonal-neutral URL.
 */
import type { Metadata } from 'next';
import { getServerStoreContext } from '@/lib/server-store-context';
import { resolvePublicOrigin } from '@/lib/server-api-url';
import { generateThemePageMetadata } from '@/lib/seo/theme-page-copy';
import BlackFridayPageClient from '../blackfriday/BlackFridayPageClient';
import { campaignPage } from '../blackfriday/cards';

interface Props { params: Promise<{ locale: string }> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const [{ locale }, ctx, origin] = await Promise.all([params, getServerStoreContext({ cache: 'no-store' }), resolvePublicOrigin()]);
  return generateThemePageMetadata({ route: 'sale', locale, context: ctx, origin });
}

export default async function Page({ params }: Props) {
  const { locale } = await params;
  const { cards, words } = await campaignPage(locale);
  return <BlackFridayPageClient cards={cards} words={words} />;
}
