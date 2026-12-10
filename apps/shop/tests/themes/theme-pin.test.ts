import { afterEach, describe, expect, it, vi } from 'vitest';

const ORIGINAL_ENV = { ...process.env };

async function loadThemePinModule() {
  vi.resetModules();
  return import('@/lib/theme-pin');
}

describe('theme pin configuration', () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.resetModules();
  });

  it('returns null when no pin env is configured', async () => {
    delete process.env.THEME_SLUG_PIN;
    delete process.env.THEME_VERSION_PIN;

    const { getThemePin, buildPinnedActiveTheme } = await loadThemePinModule();

    expect(getThemePin()).toBeNull();
    expect(buildPinnedActiveTheme()).toBeNull();
  });

  it('returns null for blank or whitespace-only slug', async () => {
    process.env.THEME_SLUG_PIN = '   ';
    const { getThemePin } = await loadThemePinModule();
    expect(getThemePin()).toBeNull();
  });

  it('reads slug-only pin with no version', async () => {
    process.env.THEME_SLUG_PIN = 'esim';
    delete process.env.THEME_VERSION_PIN;

    const { getThemePin } = await loadThemePinModule();
    expect(getThemePin()).toEqual({ slug: 'esim', version: undefined });
  });

  it('trims slug and version values', async () => {
    process.env.THEME_SLUG_PIN = ' esim ';
    process.env.THEME_VERSION_PIN = ' 0.0.1 ';

    const { getThemePin, buildPinnedActiveTheme } = await loadThemePinModule();

    expect(getThemePin()).toEqual({ slug: 'esim', version: '0.0.1' });
    expect(buildPinnedActiveTheme()).toEqual({
      slug: 'esim',
      version: '0.0.1',
      source: 'installed',
      config: {},
      activatedAt: '',
    });
  });

  it('builds a versionless pinned active theme when only the slug is set', async () => {
    process.env.THEME_SLUG_PIN = 'esim';
    delete process.env.THEME_VERSION_PIN;

    const { buildPinnedActiveTheme } = await loadThemePinModule();
    const pinned = buildPinnedActiveTheme();

    expect(pinned).toMatchObject({ slug: 'esim', version: '', source: 'installed' });
    expect(pinned?.config).toEqual({});
  });
});

describe('buildServerActiveTheme', () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.resetModules();
  });

  // The active theme as the core API reports it inside the store context.
  const reported = {
    slug: 'bokmoo',
    version: '1.1.88',
    source: 'official-market',
    type: 'pack',
    config: { site: { supportEmail: 'support@example.com' } },
  };

  it('hands over the theme the context names, with where it comes from and its config', async () => {
    delete process.env.THEME_SLUG_PIN;
    const { buildServerActiveTheme } = await loadThemePinModule();

    expect(buildServerActiveTheme({ theme: reported })).toEqual({
      slug: 'bokmoo',
      version: '1.1.88',
      source: 'official-market',
      config: reported.config,
      activatedAt: '',
    });
  });

  it('is null without a context or a theme, so the browser asks the endpoint first', async () => {
    delete process.env.THEME_SLUG_PIN;
    const { buildServerActiveTheme } = await loadThemePinModule();

    expect(buildServerActiveTheme(null)).toBeNull();
    expect(buildServerActiveTheme(undefined)).toBeNull();
    expect(buildServerActiveTheme({})).toBeNull();
    expect(buildServerActiveTheme({ theme: null })).toBeNull();
    expect(buildServerActiveTheme({ theme: { slug: '   ' } })).toBeNull();
    expect(buildServerActiveTheme({ theme: { version: '1.1.88' } })).toBeNull();
  });

  it('reads a context from a core that says neither where the theme comes from nor its version', async () => {
    delete process.env.THEME_SLUG_PIN;
    const { buildServerActiveTheme } = await loadThemePinModule();

    expect(buildServerActiveTheme({ theme: { slug: 'bokmoo', config: 'not-an-object' } })).toEqual({
      slug: 'bokmoo',
      version: '',
      source: 'installed',
      config: {},
      activatedAt: '',
    });
  });

  it('does not trust a value outside the known sources', async () => {
    delete process.env.THEME_SLUG_PIN;
    const { buildServerActiveTheme } = await loadThemePinModule();

    expect(buildServerActiveTheme({ theme: { ...reported, source: 'builtin ' } })?.source).toBe('installed');
    expect(buildServerActiveTheme({ theme: { ...reported, source: 'builtin' } })?.source).toBe('builtin');
  });

  it('names the pinned theme on a pinned worker, where the pin is what the browser starts from', async () => {
    process.env.THEME_SLUG_PIN = 'esim';
    process.env.THEME_VERSION_PIN = '0.0.33';
    const { applyThemePinToServerStoreContext, buildPinnedActiveTheme, buildServerActiveTheme } =
      await loadThemePinModule();

    const context = applyThemePinToServerStoreContext({
      storeId: '1',
      storeName: 'Bokmoo',
      logo: null,
      theme: reported,
      settings: {},
      status: 'active',
      defaultLocale: 'en',
      supportedLocales: ['en'],
    } as never);

    expect(buildServerActiveTheme(context)).toMatchObject({ slug: 'esim', version: '0.0.33' });
    // The pin is the one the page hands over as the theme to start from; the context's copy is not used.
    expect(buildPinnedActiveTheme()).toMatchObject({ slug: 'esim', version: '0.0.33' });
  });
});

describe('applyThemePinToServerStoreContext', () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.resetModules();
  });

  function makeContext() {
    return {
      storeId: '1',
      storeName: 'Bokmoo',
      logo: null,
      theme: {
        slug: 'bokmoo',
        version: '1.1.52',
        config: { colors: { primary: '#d4af37' } },
        pluginSlug: 'bokmoo',
      },
      settings: {},
      status: 'active',
      defaultLocale: 'en',
      supportedLocales: ['en', 'zh-Hans'],
    };
  }

  it('passes the context through unchanged when no pin is configured', async () => {
    delete process.env.THEME_SLUG_PIN;
    const { applyThemePinToServerStoreContext } = await loadThemePinModule();
    const context = makeContext();

    expect(applyThemePinToServerStoreContext(context)).toBe(context);
    expect(applyThemePinToServerStoreContext(null)).toBeNull();
  });

  it('replaces the API-reported theme with the pinned theme and drops its config', async () => {
    process.env.THEME_SLUG_PIN = 'esim';
    process.env.THEME_VERSION_PIN = '0.0.1';

    const { applyThemePinToServerStoreContext } = await loadThemePinModule();
    const pinned = applyThemePinToServerStoreContext(makeContext() as any) as any;

    expect(pinned.storeName).toBe('Bokmoo');
    expect(pinned.theme).toEqual({
      slug: 'esim',
      version: '0.0.1',
      config: undefined,
      pluginSlug: undefined,
    });
  });

  it('pins a themeless context (API outage fallback path)', async () => {
    process.env.THEME_SLUG_PIN = 'esim';
    process.env.THEME_VERSION_PIN = '0.0.1';

    const { applyThemePinToServerStoreContext } = await loadThemePinModule();
    const context = { ...makeContext(), theme: null } as any;
    const pinned = applyThemePinToServerStoreContext(context) as any;

    expect(pinned.theme).toEqual({
      slug: 'esim',
      version: '0.0.1',
      config: undefined,
      pluginSlug: undefined,
    });
  });
});

describe('getServerStoreContext pin chokepoint', () => {
  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    vi.resetModules();
  });

  it('applies the pin to the fallback context when the API is unreachable', async () => {
    process.env.NEXT_PUBLIC_FALLBACK_STORE_NAME = 'Bokmoo';
    process.env.NEXT_PUBLIC_FALLBACK_THEME_SLUG = 'bokmoo';
    process.env.THEME_SLUG_PIN = 'esim';
    process.env.THEME_VERSION_PIN = '0.0.1';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));

    const { getServerStoreContext } = await import('@/lib/server-store-context');
    const context = await getServerStoreContext({ cache: 'no-store' }) as any;

    expect(context).not.toBeNull();
    expect(context.theme).toMatchObject({ slug: 'esim', version: '0.0.1' });
    expect(context.theme.config).toBeUndefined();

    vi.unstubAllGlobals();
  });

  it('leaves unpinned resolution untouched', async () => {
    delete process.env.THEME_SLUG_PIN;
    delete process.env.THEME_VERSION_PIN;
    process.env.NEXT_PUBLIC_FALLBACK_STORE_NAME = 'Bokmoo';
    process.env.NEXT_PUBLIC_FALLBACK_THEME_SLUG = 'bokmoo';
    process.env.NEXT_PUBLIC_FALLBACK_THEME_VERSION = '1.1.52';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));

    const { getServerStoreContext } = await import('@/lib/server-store-context');
    const context = await getServerStoreContext({ cache: 'no-store' }) as any;

    expect(context.theme).toMatchObject({ slug: 'bokmoo', version: '1.1.52' });

    vi.unstubAllGlobals();
  });
});
