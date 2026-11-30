/**
 * The pages a theme declares for itself (theme.json → `x-jiffoo-pages`).
 *
 * This is the last route to be asked: every path the storefront knows
 * answers before it. What reaches it is served when the active theme
 * declares it, with the theme's own title and description, and is not found
 * when nothing does — as before this route existed. The theme's component
 * renders client-side (ThemePageClient), as every packaged theme does.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { ServerStoreContext } from '@/lib/server-store-context';
import { getServerStoreContext } from '@/lib/server-store-context';
import { resolvePublicOrigin } from '@/lib/server-api-url';
import { generateThemeDefaultMetadata, resolveBrandName } from '@/lib/seo/theme-page-copy';
import { NOINDEX_DIRECTIVE } from '@/lib/seo/indexing';
import { generateDynamicItemMetadata } from '@/lib/seo/route-metadata';
import { feedForThemePage, loadThemeManifest, matchThemePage, parseThemePageDeclarations, themeOwnedPageCopy, themePagesSlug, themePagesVersion, type ThemePageMatch } from '@/lib/themes/theme-pages';
import ThemePageClient from './ThemePageClient';

interface Props {
  params: Promise<{ locale: string; segments: string[] }>;
}

interface DeclaredPage {
  context: ServerStoreContext | null;
  manifest: Record<string, unknown> | null;
  /** The page of the active theme that answers the requested path, or null when none does. */
  match: ThemePageMatch | null;
}

async function resolveDeclaredPage(segments: string[]): Promise<DeclaredPage> {
  const context = await getServerStoreContext({ cache: 'no-store' });
  const slug = themePagesSlug(context?.theme?.slug);
  if (!slug) return { context, manifest: null, match: null };
  const manifest = await loadThemeManifest(slug, themePagesVersion(context?.theme?.version));
  return { context, manifest, match: manifest ? matchThemePage(parseThemePageDeclarations(manifest['x-jiffoo-pages']), `/${segments.join('/')}`) : null };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale, segments } = await params;
  const [{ context, manifest, match }, origin] = await Promise.all([resolveDeclaredPage(segments), resolvePublicOrigin()]);
  if (!match) return generateThemeDefaultMetadata({ locale, context });
  // One item of a feed the theme declares for this page: the item's own title, description and share card.
  const feed = feedForThemePage(manifest, match.page);
  const itemId = feed ? match.params[feed.idField] : undefined;
  if (feed && itemId !== undefined) {
    return generateDynamicItemMetadata({ page: feed, id: itemId, locale, context, origin, fallbackTitle: match.page.component });
  }
  const canonical = new URL(`/${locale}${match.page.path}`, origin).toString();
  const copy = themeOwnedPageCopy(manifest, match.page, locale, resolveBrandName(context) || 'Jiffoo');
  if (!copy) {
    // A page the theme serves but does not describe: reachable, but not for a crawler's index until it does.
    return { ...(await generateThemeDefaultMetadata({ locale, context })), alternates: { canonical }, robots: NOINDEX_DIRECTIVE };
  }
  return { title: copy.title, description: copy.description, alternates: { canonical } };
}

export default async function ThemeOwnedPage({ params }: Props) {
  const { segments } = await params;
  const { match } = await resolveDeclaredPage(segments);
  if (!match) notFound();
  return <ThemePageClient component={match.page.component} params={match.params} />;
}
