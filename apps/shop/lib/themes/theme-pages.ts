/**
 * Pages a theme pack owns (theme.json → `x-jiffoo-pages`).
 *
 * Until this, a theme could only fill the pages every storefront has. A
 * theme that is more than a shop — a blog with a community hall, say —
 * declares the paths it answers and the component of its runtime that
 * renders each; the storefront's catch-all route serves them. This module
 * holds the matching, which is pure, and reads the declaration from the
 * theme's own manifest on the server, the way the data-fed detail pages
 * read their feeds.
 */
import type { ThemeDynamicPage, ThemePageRoute } from 'shared/src/types/theme';
import { parseDynamicPageDeclarations } from '@/lib/themes/theme-seo';
import { resolveServerApiOrigin } from '@/lib/server-api-url';

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 2_000;

/** A segment is static (`community`) or a parameter (`:slug`); a component is a key of the runtime's dictionary. */
const STATIC_SEGMENT = /^[a-z0-9-]+$/;
const PARAM_SEGMENT = /^:[a-zA-Z][a-zA-Z0-9]*$/;
const COMPONENT_NAME = /^[A-Z][a-zA-Z0-9]*$/;

/** The pages a pack declares; an entry without a well-formed path and component name is not a page. */
export function parseThemePageDeclarations(value: unknown): ThemePageRoute[] {
  if (!Array.isArray(value)) return [];
  const pages: ThemePageRoute[] = [];
  for (const entry of value as Array<Record<string, unknown>>) {
    const { path, component } = entry ?? {};
    if (typeof path !== 'string' || typeof component !== 'string') continue;
    if (!path.startsWith('/') || path.length < 2 || path.endsWith('/') || path.includes('//')) continue;
    const segments = path.slice(1).split('/');
    if (!segments.every((segment) => STATIC_SEGMENT.test(segment) || PARAM_SEGMENT.test(segment))) continue;
    if (new Set(segments).size !== segments.length) continue;
    if (!COMPONENT_NAME.test(component)) continue;
    pages.push({ path, component });
  }
  return pages;
}

export interface ThemePageMatch {
  page: ThemePageRoute;
  /** The `:name` segments of the declared path, decoded. */
  params: Record<string, string>;
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** The declared page that answers a storefront path (without its locale prefix), or null when none does. */
export function matchThemePage(pages: readonly ThemePageRoute[], pathname: string): ThemePageMatch | null {
  const wanted = pathname.split('/').filter(Boolean).map(safeDecode);
  for (const page of pages) {
    const pattern = page.path.slice(1).split('/');
    if (pattern.length !== wanted.length) continue;
    const params: Record<string, string> = {};
    let matches = true;
    pattern.forEach((segment, index) => {
      if (segment.startsWith(':')) params[segment.slice(1)] = wanted[index]!;
      else if (segment !== wanted[index]) matches = false;
    });
    if (matches) return { page, params };
  }
  return null;
}

/** The path of a declared page with its parameters filled in, for a link or the sitemap. */
export function themePagePath(page: ThemePageRoute, params: Record<string, string> = {}): string {
  const segments = page.path.slice(1).split('/').map((segment) => (segment.startsWith(':') ? encodeURIComponent(params[segment.slice(1)] ?? '') : segment));
  return `/${segments.join('/')}`;
}

/** The pages that need no parameters and so can be listed for a crawler. */
export function staticThemePages(pages: readonly ThemePageRoute[]): ThemePageRoute[] {
  return pages.filter((page) => !page.path.includes('/:'));
}

/** The theme whose pages apply on this deployment: the active theme, else the pinned or fallback slug. */
export function themePagesSlug(activeThemeSlug?: string | null): string | undefined {
  const slug = activeThemeSlug || process.env.THEME_SLUG_PIN || process.env.NEXT_PUBLIC_FALLBACK_THEME_SLUG;
  return slug?.trim() || undefined;
}

export function themePagesVersion(activeThemeVersion?: string | null): string | undefined {
  const version = activeThemeVersion || process.env.THEME_VERSION_PIN;
  return version?.trim() || undefined;
}

/** Where a pack's manifest lives on the Core API: the versioned library when a version is pinned, else the pack's canonical folder. */
function manifestUrl(slug: string, version: string | undefined, apiOrigin: string): string {
  const pack = version ? `.versions/${encodeURIComponent(slug)}/${encodeURIComponent(version)}` : encodeURIComponent(slug);
  return `${apiOrigin.replace(/\/$/, '')}/extensions/themes/shop/${pack}/theme.json`;
}

/**
 * The active theme's manifest as the server last read it, for a minute per
 * server instance. Fails open: a pack that cannot be read owns no pages, and
 * a page that asked for it is simply not found.
 */
const manifests = new Map<string, { manifest: Record<string, unknown>; fetchedAt: number }>();

export async function loadThemeManifest(slug: string, version?: string | null, options: { apiOrigin?: string } = {}): Promise<Record<string, unknown> | null> {
  const versionWanted = version?.trim() || undefined;
  const key = `${slug}:${versionWanted ?? 'latest'}`;
  const cached = manifests.get(key);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) return cached.manifest;

  let manifest: Record<string, unknown> | null = null;
  try {
    const origin = options.apiOrigin ?? (await resolveServerApiOrigin());
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(manifestUrl(slug, versionWanted, origin), { signal: controller.signal, cache: 'no-store', headers: { accept: 'application/json' } });
      if (response.ok) {
        const body = (await response.json()) as Record<string, unknown>;
        // The pack must say who it is: a manifest for another slug or version is not the one asked for.
        if (body && typeof body === 'object' && body.slug === slug && (!versionWanted || body.version === versionWanted)) manifest = body;
      }
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    manifest = null;
  }
  if (manifest) manifests.set(key, { manifest, fetchedAt: Date.now() });
  return manifest;
}

/** The pages the active theme declares; empty when it declares none. */
export async function declaredThemePages(activeTheme?: { slug?: string | null; version?: string | null }): Promise<ThemePageRoute[]> {
  const slug = themePagesSlug(activeTheme?.slug);
  if (!slug) return [];
  const manifest = await loadThemeManifest(slug, themePagesVersion(activeTheme?.version));
  return manifest ? parseThemePageDeclarations(manifest['x-jiffoo-pages']) : [];
}

/** The page that answers a storefront path, and its segments; null when the theme declares none for it. */
export async function resolveThemePage(pathname: string, activeTheme?: { slug?: string | null; version?: string | null }): Promise<ThemePageMatch | null> {
  return matchThemePage(await declaredThemePages(activeTheme), pathname);
}

/**
 * The feed a parameterised page reads its items from, when the theme declares
 * one (`x-jiffoo-seo.dynamicPages`) for the same path shape — the declaration
 * the fixed `/games/:id` and `/articles/:id` routes use. Each item then gets
 * its own title, description, share card and sitemap entry.
 */
export function feedForThemePage(manifest: Record<string, unknown> | null, page: ThemePageRoute): ThemeDynamicPage | undefined {
  if (!page.path.includes('/:') || !manifest) return undefined;
  const seo = manifest['x-jiffoo-seo'] as { dynamicPages?: unknown } | undefined;
  return parseDynamicPageDeclarations(seo?.dynamicPages).find((candidate) => candidate.path === page.path);
}

export interface ThemeOwnedPageCopy {
  title: string;
  description: string;
}

/** The part of `x-jiffoo-seo` this reads, loosely: page → locale → copy. */
interface SeoDeclaration {
  pages?: Record<string, Record<string, { title?: unknown; description?: unknown }>>;
}

/**
 * The title and description a theme declares for one of its own pages
 * (`x-jiffoo-seo.pages`, keyed by the page's path), in the visitor's language
 * when it has one and with the brand filled in; null when it declares none.
 */
export function themeOwnedPageCopy(manifest: Record<string, unknown> | null, page: ThemePageRoute, locale: string, brandName: string): ThemeOwnedPageCopy | null {
  const pages = (manifest?.['x-jiffoo-seo'] as SeoDeclaration | undefined)?.pages;
  const declared = pages?.[page.path];
  const entry = declared?.[locale] ?? declared?.en;
  if (!entry || typeof entry.title !== 'string' || !entry.title.trim() || typeof entry.description !== 'string') return null;
  const fill = (value: string) => value.split('{brand}').join(brandName);
  return { title: fill(entry.title.trim()), description: fill(entry.description) };
}
