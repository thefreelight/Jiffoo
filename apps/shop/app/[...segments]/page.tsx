/**
 * The pages a theme declares for itself (theme.json → `x-jiffoo-pages`).
 *
 * This route sits outside the locale segment on purpose. It is the last
 * route to be asked — every path the storefront knows answers before it —
 * and a path no theme declares is answered with a real 404: the decision is
 * made before anything streams, which it could not be from inside the
 * locale layout (its content streams inside a Suspense boundary, and a
 * not-found raised there arrives after the status has been sent).
 *
 * A declared path is served with the theme's component, wrapped in the same
 * providers the locale layout gives its own routes.
 *
 * An item of a declared, parameterised path (`/essays/:slug`) is a different
 * matter: whether it exists can only be known by reading the theme's feed,
 * and a not-found raised after that read does not set the status — see the
 * note in generateMetadata. Such an item the feed does not hold is served
 * with noindex, as the fixed `/articles/[id]` route serves it, never as a 404.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { isSupportedLocale, type Locale } from 'shared/src/i18n';
import { getServerStoreContext } from '@/lib/server-store-context';
import type { StoreContext } from '@/lib/store-context';
import { resolvePublicOrigin } from '@/lib/server-api-url';
import { buildPinnedActiveTheme, buildServerActiveTheme } from '@/lib/theme-pin';
import { LocaleProviders } from '@/components/locale-providers';
import { generateDynamicItemMetadata } from '@/lib/seo/route-metadata';
import { feedForThemePage, loadThemeManifest, matchThemePage, parseThemePageDeclarations, themeOwnedPageCopy, themePagesSlug, themePagesVersion, type ThemePageMatch } from '@/lib/themes/theme-pages';
import ThemePageClient from './ThemePageClient';

interface Props {
  params: Promise<{ segments: string[] }>;
}

interface DeclaredPage {
  /** The storefront's language, the first segment; null when it is not one. */
  locale: Locale | null;
  context: StoreContext | null;
  manifest: Record<string, unknown> | null;
  /** The page of the active theme that answers the requested path, or null when none does. */
  match: ThemePageMatch | null;
}

/** The first segment names the language; the rest is the path the theme may declare. */
async function resolveDeclaredPage(segments: string[]): Promise<DeclaredPage> {
  const [first, ...rest] = segments;
  const locale = first && isSupportedLocale(first) ? (first as Locale) : null;
  // Cast as the locale layout casts it: the server shape is the storefront's with its optional fields.
  const context = (await getServerStoreContext({ cache: 'no-store' })) as unknown as StoreContext | null;
  if (!locale) return { locale: null, context, manifest: null, match: null };
  const slug = themePagesSlug(context?.theme?.slug);
  if (!slug) return { locale, context, manifest: null, match: null };
  const manifest = await loadThemeManifest(slug, themePagesVersion(context?.theme?.version));
  return { locale, context, manifest, match: manifest ? matchThemePage(parseThemePageDeclarations(manifest['x-jiffoo-pages']), `/${rest.join('/')}`) : null };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { segments } = await params;
  const [{ locale, context, manifest, match }, origin] = await Promise.all([resolveDeclaredPage(segments), resolvePublicOrigin()]);
  // Undeclared, or not in a language the storefront speaks: not found, decided before anything streams.
  if (!locale || !match) notFound();
  // One item of a feed the theme declares for this page: the item's own title, description and share card.
  const feed = feedForThemePage(manifest, match.page);
  const itemId = feed ? match.params[feed.idField] : undefined;
  if (feed && itemId !== undefined) {
    // An id the read feed does not hold gets the fallback title and noindex from the item metadata, and that
    // is all this function can do about it. A not-found raised here does not set the status for a browser:
    // Next streams metadata and does not wait for this function, so by the time it throws the 200 is sent —
    // and the throw then discards the noindex the fallback would have carried, leaving the page indexable.
    // Only the crawlers Next waits for (`htmlLimitedBots`) would see the 404. A real 404 for every visitor
    // has to be decided before rendering, which this route cannot do for an item it must read a feed to know.
    return generateDynamicItemMetadata({ page: feed, id: itemId, locale, context, origin, fallbackTitle: 'Page' });
  }
  const canonical = new URL(`/${locale}${match.page.path}`, origin).toString();
  const copy = themeOwnedPageCopy(manifest, match.page, locale, (context?.storeName ?? '').trim() || 'Jiffoo');
  if (!copy) {
    // A page the theme serves but does not describe: reachable, but not for a crawler's index until it does.
    return { title: match.page.component, alternates: { canonical }, robots: { index: false, follow: false } };
  }
  return { title: copy.title, description: copy.description, alternates: { canonical } };
}

export default async function ThemeOwnedPage({ params }: Props) {
  const { segments } = await params;
  const { locale, context, manifest, match } = await resolveDeclaredPage(segments);
  if (!locale || !match) notFound();
  return (
    <LocaleProviders
      locale={locale}
      initialContext={context}
      initialActiveTheme={buildPinnedActiveTheme()}
      serverActiveTheme={buildServerActiveTheme(context)}
      themeManifest={manifest}
    >
      <ThemePageClient component={match.page.component} params={match.params} />
    </LocaleProviders>
  );
}
