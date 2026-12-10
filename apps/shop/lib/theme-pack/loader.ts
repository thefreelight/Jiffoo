/**
 * Theme Pack Loader
 *
 * Responsible for loading Theme Pack resources (CSS/JSON/assets) from the server.
 * Handles caching and cache invalidation based on theme version.
 */

import type {
  ThemePackManifest,
  PageTemplate,
  ActiveTheme,
  SettingsSchema,
} from './types';

/** Theme asset path relative to the API origin */
const EXTENSIONS_BASE = '/extensions/themes/shop';

function resolveThemeAssetsOrigin(): string {
  // Theme assets are exposed through the storefront's `/extensions` proxy.
  // Keeping them same-origin satisfies the storefront CSP and avoids making
  // installed themes depend on a separately allowlisted API hostname.
  return '';
}

function withThemeAssetsOrigin(path: string): string {
  const origin = resolveThemeAssetsOrigin();
  if (!origin) {
    return path;
  }

  return `${origin}${path}`;
}

/** Cache for loaded resources */
const resourceCache = new Map<string, unknown>();
const resolvedBaseUrlCache = new Map<string, string>();

/**
 * Get the base URL for a theme's assets
 */
function getBaseUrlCacheKey(slug: string, version?: string): string {
  return `${slug}:base-url:${version || 'latest'}`;
}

function appendVersionQuery(url: string, version?: string): string {
  return version ? `${url}?v=${version}` : url;
}

function getLegacyThemeBaseUrl(slug: string): string {
  return withThemeAssetsOrigin(`${EXTENSIONS_BASE}/${slug}`);
}

function getVersionedThemeBaseUrl(slug: string, version: string): string {
  return withThemeAssetsOrigin(`${EXTENSIONS_BASE}/.versions/${slug}/${version}`);
}

function getThemeBaseUrlCandidates(slug: string, version?: string): string[] {
  // Versioned requests are pinned to the versioned path: silently serving
  // legacy same-slug assets would break the installed-version source of truth.
  if (!version) {
    return [getLegacyThemeBaseUrl(slug)];
  }

  return [getVersionedThemeBaseUrl(slug, version)];
}

function setResolvedThemeBaseUrl(slug: string, baseUrl: string, version?: string): void {
  resolvedBaseUrlCache.set(getBaseUrlCacheKey(slug, version), baseUrl);
}

function getResolvedThemeBaseUrl(slug: string, version?: string): string {
  return resolvedBaseUrlCache.get(getBaseUrlCacheKey(slug, version))
    || (version ? getVersionedThemeBaseUrl(slug, version) : getLegacyThemeBaseUrl(slug));
}

export function getThemeBaseUrl(slug: string, version?: string): string {
  return getResolvedThemeBaseUrl(slug, version);
}

/**
 * Get cache key for a resource
 */
function getCacheKey(slug: string, resource: string, version?: string): string {
  return `${slug}:${resource}:${version || 'latest'}`;
}

/**
 * localStorage key holding the last successfully fetched active theme.
 * Serves as a stale fallback when the active-theme request fails (flaky
 * network, API timeout) so an already-working storefront keeps rendering
 * instead of failing over to the error UI.
 */
const LAST_GOOD_ACTIVE_THEME_STORAGE_KEY = 'jiffoo:theme-pack:last-good-active-theme';

function readLastGoodActiveTheme(): ActiveTheme | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(LAST_GOOD_ACTIVE_THEME_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as ActiveTheme;
    if (!parsed || typeof parsed !== 'object' || typeof parsed.slug !== 'string' || !parsed.slug) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writeLastGoodActiveTheme(theme: ActiveTheme): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(LAST_GOOD_ACTIVE_THEME_STORAGE_KEY, JSON.stringify(theme));
  } catch {
    // Best-effort only: storage may be unavailable (quota, private mode).
  }
}

/**
 * Keep an active theme the page already trusts as the last-known-good one, so
 * a later failed lookup still has it to fall back on. For a theme the server
 * handed over with the page, which never went through `fetchActiveTheme`.
 */
export function rememberActiveTheme(theme: ActiveTheme): void {
  writeLastGoodActiveTheme(theme);
}

/**
 * Fetch active theme from API.
 * On failure, falls back to the last-known-good active theme persisted in
 * localStorage so transient network errors do not break theme resolution.
 */
export async function fetchActiveTheme(): Promise<ActiveTheme | null> {
  try {
    const { themesApi } = await import('@/lib/api');
    const response = await themesApi.getActiveTheme();
    if (!response.success) {
      throw new Error(response.error?.message || 'Failed to fetch active theme');
    }
    const activeTheme = (response.data || null) as ActiveTheme | null;
    if (activeTheme) {
      writeLastGoodActiveTheme(activeTheme);
    }
    return activeTheme;
  } catch (error) {
    const lastGood = readLastGoodActiveTheme();
    if (lastGood) {
      console.warn(
        '[ThemePack] Active theme fetch failed; serving last-known-good active theme from local cache:',
        error,
      );
      return lastGood;
    }
    console.error('[ThemePack] Error fetching active theme:', error);
    throw error instanceof Error ? error : new Error('Failed to fetch active theme');
  }
}

/** Where a theme's manifest lives for the browser: the same address first load and every later load ask for. */
export function getManifestUrl(slug: string, version?: string): string {
  return appendVersionQuery(`${getThemeBaseUrl(slug, version)}/theme.json`, version);
}

/**
 * Fetch theme manifest (theme.json)
 * @param slug - Theme slug
 * @param version - Theme version (for cache key to ensure upgrades get fresh data)
 */
export async function fetchThemeManifest(slug: string, version?: string): Promise<ThemePackManifest | null> {
  const cacheKey = getCacheKey(slug, 'manifest', version);
  const cached = resourceCache.get(cacheKey);
  if (cached) return cached as ThemePackManifest;

  try {
    for (const baseUrl of getThemeBaseUrlCandidates(slug, version)) {
      const response = await fetch(appendVersionQuery(`${baseUrl}/theme.json`, version));
      if (!response.ok) {
        if (response.status !== 404) {
          console.warn(`[ThemePack] Failed to fetch manifest for ${slug} from ${baseUrl}:`, response.status);
        }
        continue;
      }
      const manifest = await response.json();

      // Enforce the installed-theme identity: a manifest claiming a different
      // slug or version must not be used (and must not poison the cache).
      if (manifest?.slug && manifest.slug !== slug) {
        console.warn(
          `[ThemePack] Ignoring manifest slug mismatch for ${slug}: manifest declares "${manifest.slug}"`,
        );
        continue;
      }
      if (version && manifest?.version && manifest.version !== version) {
        console.warn(
          `[ThemePack] Ignoring manifest version mismatch for ${slug}: expected ${version}, got ${manifest.version}`,
        );
        continue;
      }

      resourceCache.set(cacheKey, manifest);
      setResolvedThemeBaseUrl(slug, baseUrl, version);
      return manifest;
    }
    return null;
  } catch (error) {
    console.error(`[ThemePack] Error fetching manifest for ${slug}:`, error);
    return null;
  }
}

/**
 * Get tokens CSS URL for a theme
 */
export function getTokensCssUrl(slug: string, manifest?: ThemePackManifest, version?: string): string | null {
  const tokensPath = manifest?.entry?.tokensCSS || 'tokens.css';
  const baseUrl = getResolvedThemeBaseUrl(slug, version);
  const url = `${baseUrl}/${tokensPath}`;

  return appendVersionQuery(url, version);
}

/**
 * Get runtime JS URL for a theme when the pack ships a storefront bundle.
 */
export function getRuntimeJsUrl(slug: string, manifest?: ThemePackManifest, version?: string): string | null {
  const runtimePath = manifest?.entry?.runtimeJS;
  if (!runtimePath) {
    return null;
  }

  const baseUrl = getResolvedThemeBaseUrl(slug, version);
  const url = `${baseUrl}/${runtimePath}`;
  return appendVersionQuery(url, version);
}

/**
 * Fetch page template
 * @param slug - Theme slug
 * @param page - Page name
 * @param manifest - Theme manifest
 * @param version - Theme version (for cache key to ensure upgrades get fresh data)
 */
export async function fetchPageTemplate(
  slug: string,
  page: string,
  manifest?: ThemePackManifest,
  version?: string
): Promise<PageTemplate | null> {
  const cacheKey = getCacheKey(slug, `template:${page}`, version);
  const cached = resourceCache.get(cacheKey);
  if (cached) return cached as PageTemplate;

  try {
    const templatesDir = manifest?.entry?.templatesDir || 'templates';
    for (const baseUrl of getThemeBaseUrlCandidates(slug, version)) {
      const url = appendVersionQuery(`${baseUrl}/${templatesDir}/${page}.json`, version);
      const response = await fetch(url);

      if (!response.ok) {
        if (response.status !== 404) {
          console.warn(`[ThemePack] Failed to fetch template ${page} for ${slug} from ${baseUrl}:`, response.status);
        }
        continue;
      }
      const template = await response.json();
      resourceCache.set(cacheKey, template);
      setResolvedThemeBaseUrl(slug, baseUrl, version);
      return template;
    }
    console.debug(`[ThemePack] Template ${page}.json not found for theme ${slug}`);
    return null;
  } catch (error) {
    console.error(`[ThemePack] Error fetching template ${page} for ${slug}:`, error);
    return null;
  }
}

/**
 * Fetch settings schema
 * @param slug - Theme slug
 * @param manifest - Theme manifest
 * @param version - Theme version (for cache key to ensure upgrades get fresh data)
 */
export async function fetchSettingsSchema(
  slug: string,
  manifest?: ThemePackManifest,
  version?: string
): Promise<SettingsSchema | null> {
  const cacheKey = getCacheKey(slug, 'settingsSchema', version);
  const cached = resourceCache.get(cacheKey);
  if (cached) return cached as SettingsSchema;

  const schemaPath = manifest?.entry?.settingsSchema;
  if (!schemaPath) {
    return null;
  }

  try {
    for (const baseUrl of getThemeBaseUrlCandidates(slug, version)) {
      const url = appendVersionQuery(`${baseUrl}/${schemaPath}`, version);
      const response = await fetch(url);
      if (!response.ok) {
        if (response.status !== 404) {
          console.warn(`[ThemePack] Failed to fetch settings schema for ${slug} from ${baseUrl}:`, response.status);
        }
        continue;
      }
      const schema = await response.json();
      resourceCache.set(cacheKey, schema);
      setResolvedThemeBaseUrl(slug, baseUrl, version);
      return schema;
    }
    return null;
  } catch (error) {
    console.error(`[ThemePack] Error fetching settings schema for ${slug}:`, error);
    return null;
  }
}

/**
 * Resolve asset URL within a theme
 */
export function resolveAssetUrl(
  slug: string,
  assetPath: string,
  manifest?: ThemePackManifest,
  version?: string,
): string {
  // If it's already an absolute URL, return as-is
  if (assetPath.startsWith('http://') || assetPath.startsWith('https://')) {
    return assetPath;
  }

  // If it starts with /, it's already a root-relative path
  if (assetPath.startsWith('/')) {
    return assetPath;
  }

  // Otherwise, resolve relative to theme base
  const baseUrl = getResolvedThemeBaseUrl(slug, version);

  // If the path starts with "assets/", use it directly
  // Otherwise, if assetsDir is defined, prefix with it
  if (assetPath.startsWith('assets/')) {
    return `${baseUrl}/${assetPath}`;
  }

  const assetsDir = manifest?.entry?.assetsDir || 'assets';
  return `${baseUrl}/${assetsDir}/${assetPath}`;
}

/**
 * Clear all cached resources
 */
export function clearCache(): void {
  resourceCache.clear();
  resolvedBaseUrlCache.clear();
}

/**
 * Clear cache for a specific theme
 */
export function clearThemeCache(slug: string): void {
  for (const key of resourceCache.keys()) {
    if (key.startsWith(`${slug}:`)) {
      resourceCache.delete(key);
    }
  }
  for (const key of resolvedBaseUrlCache.keys()) {
    if (key.startsWith(`${slug}:base-url:`)) {
      resolvedBaseUrlCache.delete(key);
    }
  }
}

/**
 * Preload theme resources for better performance
 */
export async function preloadTheme(slug: string): Promise<void> {
  // Fetch manifest first
  const manifest = await fetchThemeManifest(slug);
  if (!manifest) return;

  // Preload home template (most common)
  await fetchPageTemplate(slug, 'home', manifest);

  // Preload settings schema if available
  if (manifest.entry?.settingsSchema) {
    await fetchSettingsSchema(slug, manifest);
  }
}
