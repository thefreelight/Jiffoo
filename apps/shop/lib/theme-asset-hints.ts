/**
 * The files a theme's first paint waits for: its manifest, its tokens
 * stylesheet and — for a theme that ships one — its storefront runtime.
 *
 * The browser asks for them one after another once the page's scripts run:
 * the manifest first, then the other two, because both are named in it. On
 * a connection where each round trip costs a second or more that chain is
 * most of the wait before anything of the theme shows.
 *
 * The server already knows the active theme when it renders the page, so it
 * can name the three files in the page itself. The browser then fetches them
 * alongside the page's scripts, and by the time the scripts ask, each answer
 * is already in the cache. The addresses are built with the same functions
 * the browser uses, so a preloaded file is always the one asked for.
 *
 * Only the manifest's address needs nothing but the theme's slug and version.
 * The other two are named in the manifest; a file is never guessed at, so a
 * theme is not asked for a file it does not have.
 */
import type { ActiveTheme, ThemePackManifest } from './theme-pack/types';
import { getManifestUrl, getRuntimeJsUrl, getTokensCssUrl } from './theme-pack/loader';
import { loadThemeManifest } from './themes/theme-pages';

export interface ThemeAssetHints {
  manifestUrl: string;
  tokensCssUrl: string | null;
  runtimeJsUrl: string | null;
}

/**
 * The addresses, given what the theme's manifest names as its entry files.
 * Without a readable manifest (`null`, or none handed in) only the manifest's
 * own address is named.
 */
export function buildThemeAssetHints(
  activeTheme: ActiveTheme,
  manifest?: Record<string, unknown> | null,
): ThemeAssetHints {
  const version = activeTheme.version?.trim() || undefined;
  const entry = manifest?.entry;
  // The two address builders read nothing but the entry's file names.
  const entryManifest = entry && typeof entry === 'object' ? ({ entry } as ThemePackManifest) : null;
  return {
    manifestUrl: getManifestUrl(activeTheme.slug, version),
    tokensCssUrl: entryManifest ? getTokensCssUrl(activeTheme.slug, entryManifest, version) : null,
    runtimeJsUrl: entryManifest ? getRuntimeJsUrl(activeTheme.slug, entryManifest, version) : null,
  };
}

/**
 * The hints for the active theme, reading its manifest when the page has not
 * already read it (a theme's declared pages do). The read is cached for a
 * minute per server instance and fails open to the manifest's address alone.
 */
export async function resolveThemeAssetHints(
  activeTheme: ActiveTheme,
  manifest?: Record<string, unknown> | null,
): Promise<ThemeAssetHints> {
  const read = manifest === undefined
    ? await loadThemeManifest(activeTheme.slug, activeTheme.version?.trim() || null)
    : manifest;
  return buildThemeAssetHints(activeTheme, read);
}
