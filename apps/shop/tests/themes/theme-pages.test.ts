import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  declaredThemePages,
  feedForThemePage,
  loadThemeManifest,
  matchThemePage,
  parseThemePageDeclarations,
  staticThemePages,
  themeOwnedPageCopy,
  themePagePath,
} from '@/lib/themes/theme-pages';

vi.mock('@/lib/server-api-url', () => ({ resolveServerApiOrigin: async () => 'https://api.example.test' }));

const PAGES = [
  { path: '/community', component: 'CommunityPage' },
  { path: '/essays/:slug', component: 'EssayPage' },
  { path: '/notes/:year/:slug', component: 'NotePage' },
];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('theme page declarations', () => {
  it('keeps only well-formed entries', () => {
    const parsed = parseThemePageDeclarations([
      ...PAGES,
      { path: 'community', component: 'NoLeadingSlash' },
      { path: '/trailing/', component: 'Trailing' },
      { path: '/a//b', component: 'EmptySegment' },
      { path: '/wild/*/rest', component: 'Wildcard' },
      { path: '/Upper-Case', component: 'Upper' },
      { path: '/:id/:id', component: 'RepeatedParameter' },
      { path: '/ok', component: 'lowerCase' },
      { path: '/ok', component: 'with-dash' },
      { path: 42, component: 'CommunityPage' },
      null,
    ]);
    expect(parsed).toEqual(PAGES);
    expect(parseThemePageDeclarations(undefined)).toEqual([]);
    expect(parseThemePageDeclarations({ path: '/community' })).toEqual([]);
  });

  it('answers a static path exactly and a parameterised one by its shape', () => {
    expect(matchThemePage(PAGES, '/community')).toEqual({ page: PAGES[0], params: {} });
    expect(matchThemePage(PAGES, '/essays/kong-bei-zhi-yong')).toEqual({ page: PAGES[1], params: { slug: 'kong-bei-zhi-yong' } });
    expect(matchThemePage(PAGES, '/notes/2026/li-dong')).toEqual({ page: PAGES[2], params: { year: '2026', slug: 'li-dong' } });
  });

  it('leaves every other path alone', () => {
    for (const path of ['/', '/products', '/community/hall', '/essays', '/essays/a/b', '/Community', '/notes/2026', '/cart']) {
      expect(matchThemePage(PAGES, path), path).toBeNull();
    }
    expect(matchThemePage([], '/community')).toBeNull();
  });

  it('decodes a parameterised segment and ignores trailing slashes', () => {
    expect(matchThemePage(PAGES, '/essays/%E7%A9%BA%E6%9D%AF')?.params).toEqual({ slug: '空杯' });
    expect(matchThemePage(PAGES, '/community/')?.page).toBe(PAGES[0]);
  });

  it('fills a declared path back in for links and the sitemap', () => {
    expect(themePagePath(PAGES[0])).toBe('/community');
    expect(themePagePath(PAGES[1], { slug: 'a/b' })).toBe('/essays/a%2Fb');
    expect(staticThemePages(PAGES)).toEqual([PAGES[0]]);
  });
});

describe('reading the active theme’s manifest', () => {
  const manifest = { slug: 'suxin', version: '0.0.1', 'x-jiffoo-pages': PAGES, 'x-jiffoo-seo': { pages: { '/community': { en: { title: 'Hall of {brand}', description: 'The hall' }, 'zh-Hans': { title: '雅集社群', description: '闭门研学堂' } } } } };

  it('reads the versioned library and keeps it for the next request', async () => {
    const fetchMock = vi.fn<(input: string) => Promise<Response>>(async () => new Response(JSON.stringify(manifest), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T12:00:00Z'));

    const first = await loadThemeManifest('suxin', '0.0.1');
    const second = await loadThemeManifest('suxin', '0.0.1');
    expect(first).toEqual(manifest);
    expect(second).toBe(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.example.test/extensions/themes/shop/.versions/suxin/0.0.1/theme.json');

    vi.setSystemTime(new Date('2026-11-29T12:02:00Z'));
    await loadThemeManifest('suxin', '0.0.1');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('reads the canonical folder when no version is pinned', async () => {
    const fetchMock = vi.fn<(input: string) => Promise<Response>>(async () => new Response(JSON.stringify({ ...manifest, version: '0.0.2' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await loadThemeManifest('suxin', null, { apiOrigin: 'https://api.example.test/' });
    expect(fetchMock.mock.calls[0]![0]).toBe('https://api.example.test/extensions/themes/shop/suxin/theme.json');
  });

  it('refuses a manifest that names another theme or version, and fails open', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...manifest, slug: 'other' }), { status: 200 })));
    expect(await loadThemeManifest('suxin', '0.0.1', { apiOrigin: 'https://x.test' })).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 404 })));
    expect(await loadThemeManifest('suxin', '0.0.9', { apiOrigin: 'https://x.test' })).toBeNull();

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await loadThemeManifest('suxin', '0.0.10', { apiOrigin: 'https://x.test' })).toBeNull();
    expect(await declaredThemePages({ slug: 'suxin', version: '0.0.10' })).toEqual([]);
  });

  it('lists the declared pages of the active theme', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(manifest), { status: 200 })));
    expect(await declaredThemePages({ slug: 'suxin', version: '0.0.1' })).toEqual(PAGES);
  });

  it('pairs a parameterised page with the feed the theme declares for its path shape, and nothing else', () => {
    const withFeed = {
      ...manifest,
      'x-jiffoo-seo': {
        ...manifest['x-jiffoo-seo'],
        dynamicPages: [{ path: '/essays/:slug', sources: ['/extensions/themes/shop/suxin/data/essays.json'], idField: 'slug' }],
      },
    };
    expect(feedForThemePage(withFeed, PAGES[1]!)?.idField).toBe('slug');
    // A static page never reads a feed; a parameterised one only its own declaration.
    expect(feedForThemePage(withFeed, PAGES[0]!)).toBeUndefined();
    expect(feedForThemePage(withFeed, PAGES[2]!)).toBeUndefined();
    expect(feedForThemePage(manifest, PAGES[1]!)).toBeUndefined();
    expect(feedForThemePage(null, PAGES[1]!)).toBeUndefined();
  });

  it('takes the title from the page’s own declaration, in the visitor’s language, with the brand filled in', () => {
    const page = PAGES[0]!;
    expect(themeOwnedPageCopy(manifest, page, 'zh-Hans', '素心')).toEqual({ title: '雅集社群', description: '闭门研学堂' });
    expect(themeOwnedPageCopy(manifest, page, 'fr', '素心')).toEqual({ title: 'Hall of 素心', description: 'The hall' });
    expect(themeOwnedPageCopy(manifest, PAGES[1]!, 'en', '素心')).toBeNull();
    expect(themeOwnedPageCopy(null, page, 'en', '素心')).toBeNull();
  });
});
