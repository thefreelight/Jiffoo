import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const pageMocks = vi.hoisted(() => ({
  loadThemeManifest: vi.fn(),
}));

vi.mock('@/lib/themes/theme-pages', () => ({
  loadThemeManifest: pageMocks.loadThemeManifest,
}));

import { buildThemeAssetHints, resolveThemeAssetHints } from '@/lib/theme-asset-hints';
import {
  clearCache,
  fetchThemeManifest,
  getRuntimeJsUrl,
  getTokensCssUrl,
} from '@/lib/theme-pack/loader';
import type { ActiveTheme, ThemePackManifest } from '@/lib/theme-pack/types';

const THEME: ActiveTheme = {
  slug: 'bokmoo',
  version: '1.1.88',
  source: 'official-market',
  config: {},
  activatedAt: '',
};

const MANIFEST: ThemePackManifest = {
  schemaVersion: 1,
  slug: 'bokmoo',
  name: 'Bokmoo',
  version: '1.1.88',
  target: 'shop',
  entry: { tokensCSS: 'tokens.css', runtimeJS: 'runtime/theme-runtime.js' },
};

const VERSIONED = '/extensions/themes/shop/.versions/bokmoo/1.1.88';
const MANIFEST_ONLY = {
  manifestUrl: `${VERSIONED}/theme.json?v=1.1.88`,
  tokensCssUrl: null,
  runtimeJsUrl: null,
};

describe('buildThemeAssetHints', () => {
  beforeEach(() => {
    clearCache();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('names the three files at the addresses the browser asks for later', async () => {
    // The address the runtime asks for the manifest: captured from the loader's own request.
    let askedFor = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        askedFor = String(input);
        return new Response(JSON.stringify(MANIFEST), { status: 200 });
      }),
    );
    await fetchThemeManifest('bokmoo', '1.1.88');

    const hints = buildThemeAssetHints(THEME, { ...MANIFEST });

    expect(hints.manifestUrl).toBe(askedFor);
    expect(hints.manifestUrl).toBe(`${VERSIONED}/theme.json?v=1.1.88`);
    // The stylesheet and the runtime: the same calls the theme runtime and the theme provider make.
    expect(hints.tokensCssUrl).toBe(getTokensCssUrl('bokmoo', MANIFEST, '1.1.88'));
    expect(hints.tokensCssUrl).toBe(`${VERSIONED}/tokens.css?v=1.1.88`);
    expect(hints.runtimeJsUrl).toBe(getRuntimeJsUrl('bokmoo', MANIFEST, '1.1.88'));
    expect(hints.runtimeJsUrl).toBe(`${VERSIONED}/runtime/theme-runtime.js?v=1.1.88`);
  });

  it('names no file the manifest has to vouch for while the manifest is not read', () => {
    expect(buildThemeAssetHints(THEME, null)).toEqual(MANIFEST_ONLY);
    expect(buildThemeAssetHints(THEME, undefined)).toEqual(MANIFEST_ONLY);
    expect(buildThemeAssetHints(THEME, { entry: 'tokens.css' })).toEqual(MANIFEST_ONLY);
    expect(buildThemeAssetHints(THEME, { schemaVersion: 1 })).toEqual(MANIFEST_ONLY);
  });

  it('names no runtime for a theme whose manifest ships none', () => {
    const hints = buildThemeAssetHints(THEME, { ...MANIFEST, entry: { tokensCSS: 'styles/tokens.css' } });

    expect(hints.tokensCssUrl).toBe(`${VERSIONED}/styles/tokens.css?v=1.1.88`);
    expect(hints.runtimeJsUrl).toBeNull();
  });

  it('uses the theme path without a version and without a cache-busting query', () => {
    const hints = buildThemeAssetHints({ ...THEME, version: '' }, { ...MANIFEST });

    expect(hints.manifestUrl).toBe('/extensions/themes/shop/bokmoo/theme.json');
    expect(hints.tokensCssUrl).toBe('/extensions/themes/shop/bokmoo/tokens.css');
    expect(hints.runtimeJsUrl).toBe('/extensions/themes/shop/bokmoo/runtime/theme-runtime.js');
  });
});

describe('resolveThemeAssetHints', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses the manifest it is handed and reads nothing', async () => {
    const hints = await resolveThemeAssetHints(THEME, { entry: { runtimeJS: 'runtime/theme-runtime.js' } });

    expect(hints.runtimeJsUrl).toBe(`${VERSIONED}/runtime/theme-runtime.js?v=1.1.88`);
    expect(pageMocks.loadThemeManifest).not.toHaveBeenCalled();
  });

  it('reads the manifest when the page has not already read it', async () => {
    pageMocks.loadThemeManifest.mockResolvedValueOnce(MANIFEST);

    const hints = await resolveThemeAssetHints(THEME);

    expect(pageMocks.loadThemeManifest).toHaveBeenCalledWith('bokmoo', '1.1.88');
    expect(hints.tokensCssUrl).toBe(`${VERSIONED}/tokens.css?v=1.1.88`);
    expect(hints.runtimeJsUrl).toBe(`${VERSIONED}/runtime/theme-runtime.js?v=1.1.88`);
  });

  it('goes with the manifest address alone when the manifest cannot be read', async () => {
    pageMocks.loadThemeManifest.mockResolvedValueOnce(null);

    await expect(resolveThemeAssetHints(THEME)).resolves.toEqual(MANIFEST_ONLY);
  });
});
