import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThemeDynamicPage } from 'shared/src/types/theme';
import { declaredDynamicPages, dynamicPageCopy, dynamicPageItemId, dynamicPagePath, feedTtlMs } from '@/lib/seo/dynamic-pages';
import { parseDynamicPageDeclarations } from '@/lib/themes/theme-seo';

const ORIGIN = 'https://shop.example';
const CATALOG: ThemeDynamicPage = { path: '/games/:id', sources: ['https://feed.example/featured.json', 'https://feed.example/all.json'], items: 'games', idField: 'id' };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('parseDynamicPageDeclarations', () => {
  it('keeps a well-formed declaration and trims what it names', () => {
    const [page] = parseDynamicPageDeclarations([{ ...CATALOG, titleField: ' title ', changeFrequency: 'daily', priority: 0.6 }]);
    expect(page).toEqual({ ...CATALOG, titleField: 'title', changeFrequency: 'daily', priority: 0.6 });
  });

  it('drops entries that cannot make a page', () => {
    expect(parseDynamicPageDeclarations([
      { path: 'games/:id', sources: ['https://feed.example/a.json'], idField: 'id' },
      { path: '/games', sources: ['https://feed.example/a.json'], idField: 'id' },
      { path: '/games/:id', sources: [], idField: 'id' },
      { path: '/games/:id', sources: ['feed.example/a.json'], idField: 'id' },
      { path: '/games/:id', sources: ['https://feed.example/a.json'] },
    ])).toEqual([]);
    expect(parseDynamicPageDeclarations('none')).toEqual([]);
  });

  it('ignores values outside the declared ranges', () => {
    const [page] = parseDynamicPageDeclarations([{ ...CATALOG, changeFrequency: 'sometimes', priority: 7 }]);
    expect(page?.changeFrequency).toBeUndefined();
    expect(page?.priority).toBeUndefined();
  });
});

describe('dynamicPagePath', () => {
  it('fills each :name segment from the item', () => {
    expect(dynamicPagePath(CATALOG, { id: 'gm-38129' })).toBe('/games/gm-38129');
    expect(dynamicPagePath({ ...CATALOG, path: '/games/:id/:slug' }, { id: 2048, slug: 'number puzzle' })).toBe('/games/2048/number%20puzzle');
  });

  it('gives an item without a value for a segment no page', () => {
    expect(dynamicPagePath(CATALOG, { title: 'no id' })).toBeNull();
    expect(dynamicPagePath(CATALOG, { id: '' })).toBeNull();
  });

  it('reads the id and copy from the fields the theme names', () => {
    expect(dynamicPageItemId({ ...CATALOG, idField: 'slug' }, { slug: 'tetris' })).toBe('tetris');
    expect(dynamicPageItemId(CATALOG, { title: 'no id' })).toBeNull();
    const item = { name: 'Tetris', summary: 'Stack the blocks', thumb: 'https://img.example/tetris.jpg' };
    expect(dynamicPageCopy({ ...CATALOG, titleField: 'name', descriptionField: 'summary' }, item)).toEqual({ title: 'Tetris', description: 'Stack the blocks' });
    expect(dynamicPageCopy(CATALOG, item)).toEqual({ title: undefined, description: undefined });
  });
});

describe('loadDynamicPageItems', () => {
  const respond = (body: unknown, status = 200) => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/all.json')) return new Response(JSON.stringify(body), { status });
      return new Response(JSON.stringify({ games: [{ id: 'featured-1' }, { id: 'featured-2' }, null, 'junk'] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  beforeEach(() => {
    vi.resetModules();
  });

  it('merges every source, follows the items path and keeps only objects', async () => {
    respond({ games: [{ id: 'all-1' }, { id: 'all-2' }] });
    const fresh = await import('@/lib/seo/dynamic-pages');
    expect((await fresh.loadDynamicPageItems(CATALOG, ORIGIN)).map((item) => item.id)).toEqual(['featured-1', 'featured-2', 'all-1', 'all-2']);
  });

  it('reads the document itself when no items path is declared', async () => {
    respond([{ id: 'all-1' }]);
    const fresh = await import('@/lib/seo/dynamic-pages');
    const items = await fresh.loadDynamicPageItems({ path: '/games/:id', sources: ['https://feed.example/all.json'], idField: 'id' }, ORIGIN);
    expect(items.map((item) => item.id)).toEqual(['all-1']);
  });

  it('reads a source given as a path on the storefront itself', async () => {
    respond({ games: [{ id: 'all-1' }] });
    const fresh = await import('@/lib/seo/dynamic-pages');
    const items = await fresh.loadDynamicPageItems({ path: '/games/:id', sources: ['/all.json'], items: 'games', idField: 'id' }, ORIGIN);
    expect(items.map((item) => item.id)).toEqual(['all-1']);
    // The path is resolved against the storefront origin.
    expect(fresh.feedUrl('/extensions/themes/shop/portal/data/games.json', ORIGIN)).toBe(
      'https://shop.example/extensions/themes/shop/portal/data/games.json',
    );
  });

  it('keeps the items of a source that fails and fetches once per feed', async () => {
    const fetchMock = respond({ games: [] }, 503);
    const fresh = await import('@/lib/seo/dynamic-pages');
    const first = await fresh.loadDynamicPageItems(CATALOG, ORIGIN);
    const second = await fresh.loadDynamicPageItems(CATALOG, ORIGIN);
    expect(first.map((item) => item.id)).toEqual(['featured-1', 'featured-2']);
    expect(second).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('how long a read feed is kept', () => {
  const ESSAYS: ThemeDynamicPage = { path: '/essays/:slug', sources: ['/api/v1/cms/documents'], items: 'data.items', idField: 'slug' };
  /** One feed, answering with the given `Cache-Control`; `count` lets a test change what it serves. */
  const serve = (cacheControl: string | null, count = { value: 1 }) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { items: Array.from({ length: count.value }, (_, i) => ({ slug: `essay-${i}` })) } }), { status: 200, headers: cacheControl === null ? {} : { 'cache-control': cacheControl } }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };
  const minutesLater = async (minutes: number) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + minutes * 60 * 1000);
  };

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the max-age of the feed, within the default of ten minutes and never under a second', () => {
    expect(feedTtlMs(null)).toBe(10 * 60 * 1000);
    expect(feedTtlMs('public, max-age=30, stale-while-revalidate=120')).toBe(30 * 1000);
    expect(feedTtlMs('max-age="300"')).toBe(300 * 1000);
    // Longer than the default is cut to it; no caching at all is raised to the minimum, or every page would read the feed.
    expect(feedTtlMs('max-age=86400')).toBe(10 * 60 * 1000);
    expect(feedTtlMs('no-store')).toBe(1_000);
    expect(feedTtlMs('max-age=0')).toBe(1_000);
    expect(feedTtlMs('max-age=abc')).toBe(10 * 60 * 1000);
  });

  it('keeps a feed for the default ten minutes when it says nothing, as a packaged catalog does', async () => {
    const fetchMock = serve(null);
    const fresh = await import('@/lib/seo/dynamic-pages');
    await fresh.loadDynamicPageItems(ESSAYS, ORIGIN);
    await minutesLater(9);
    expect(await fresh.loadDynamicPageItems(ESSAYS, ORIGIN)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await minutesLater(11);
    await fresh.loadDynamicPageItems(ESSAYS, ORIGIN);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('re-reads a feed within the time its own Cache-Control names, so an essay published in the cms reaches the sitemap in thirty seconds', async () => {
    const fetchMock = serve('public, max-age=30, stale-while-revalidate=120');
    const fresh = await import('@/lib/seo/dynamic-pages');
    expect(await fresh.loadDynamicPageItems(ESSAYS, ORIGIN)).toHaveLength(1);
    // Still fresh at twenty seconds: no second read.
    await minutesLater(1 / 3);
    expect(await fresh.loadDynamicPageItems(ESSAYS, ORIGIN)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Stale past thirty: read again, and the new answer is what the page gets.
    await minutesLater(1);
    await fresh.loadDynamicPageItems(ESSAYS, ORIGIN);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await minutesLater(1);
    expect(await fresh.loadDynamicPageItems(ESSAYS, ORIGIN)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does not retry a short-lived feed on every page when its refresh fails: the minute is counted against its own ttl', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { items: [{ slug: 'essay-0' }] } }), { status: 200, headers: { 'cache-control': 'max-age=30' } }));
    vi.stubGlobal('fetch', fetchMock);
    const fresh = await import('@/lib/seo/dynamic-pages');
    await fresh.loadDynamicPageItems(ESSAYS, ORIGIN);
    // Past its thirty seconds the read fails: the previous items stay, and the next page does not ask again at once…
    vi.mocked(fetch).mockImplementation(async () => new Response('down', { status: 503 }));
    await minutesLater(1);
    expect((await fresh.loadDynamicPageItems(ESSAYS, ORIGIN)).map((item) => item.slug)).toEqual(['essay-0']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await minutesLater(0.5);
    expect(await fresh.loadDynamicPageItems(ESSAYS, ORIGIN)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // …but a minute after the failure it is asked again — not ten minutes after.
    await minutesLater(1);
    await fresh.loadDynamicPageItems(ESSAYS, ORIGIN);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('declaredDynamicPages', () => {
  it('follows the active theme, then the pinned slug, and is empty for a theme that declares none', () => {
    vi.stubEnv('THEME_SLUG_PIN', 'esim');
    expect(declaredDynamicPages()).toEqual([]);
    vi.stubEnv('THEME_SLUG_PIN', '');
    expect(declaredDynamicPages('esim')).toEqual([]);
    expect(declaredDynamicPages('not-a-theme')).toEqual([]);
  });
});

describe('dynamicPageKnowsItem', () => {
  const ESSAYS: ThemeDynamicPage = { path: '/essays/:slug', sources: ['https://feed.example/essays.json'], items: 'essays', idField: 'slug' };
  const respond = (body: unknown, status = 200) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  beforeEach(() => {
    vi.resetModules();
  });

  it('knows an item the read feed holds, by its id', async () => {
    respond({ essays: [{ slug: 'kong-bei-zhi-yong', title: '空杯之勇' }, { slug: 'li-dong-ri-ji' }] });
    const fresh = await import('@/lib/seo/dynamic-pages');
    expect(await fresh.dynamicPageKnowsItem(ESSAYS, 'kong-bei-zhi-yong', ORIGIN)).toBe(true);
    expect(await fresh.dynamicPageKnowsItem(ESSAYS, 'li-dong-ri-ji', ORIGIN)).toBe(true);
  });

  it('does not know an id the read feed does not hold', async () => {
    respond({ essays: [{ slug: 'kong-bei-zhi-yong' }] });
    const fresh = await import('@/lib/seo/dynamic-pages');
    expect(await fresh.dynamicPageKnowsItem(ESSAYS, 'does-not-exist', ORIGIN)).toBe(false);
  });

  it('does not know an item whose path would be incomplete, as that item has no page', async () => {
    // The id names it, but the path is filled from a field it lacks: there is no page to find.
    const notes: ThemeDynamicPage = { path: '/notes/:year/:slug', sources: ['https://feed.example/essays.json'], items: 'essays', idField: 'slug' };
    respond({ essays: [{ slug: 'a-note' }] });
    const fresh = await import('@/lib/seo/dynamic-pages');
    expect(await fresh.dynamicPageKnowsItem(notes, 'a-note', ORIGIN)).toBe(false);
  });

  it('says nothing when the feed could not be read, so no caller may answer not-found on it', async () => {
    respond({ essays: [] }, 503);
    const fresh = await import('@/lib/seo/dynamic-pages');
    expect(await fresh.dynamicPageKnowsItem(ESSAYS, 'kong-bei-zhi-yong', ORIGIN)).toBeNull();
    // And still nothing for an id that would not be there anyway: an unread feed cannot say so.
    expect(await fresh.dynamicPageKnowsItem(ESSAYS, 'does-not-exist', ORIGIN)).toBeNull();
  });

  it('says nothing when the feed was read but its document yields no item, as the declaration may miss it', async () => {
    respond({ articles: [{ slug: 'kong-bei-zhi-yong' }] });
    const fresh = await import('@/lib/seo/dynamic-pages');
    expect(await fresh.dynamicPageKnowsItem(ESSAYS, 'does-not-exist', ORIGIN)).toBeNull();
    expect(await fresh.dynamicPageKnowsItem(ESSAYS, 'kong-bei-zhi-yong', ORIGIN)).toBeNull();
  });

  it('says nothing when one of several sources is unread, even if another holds the item', async () => {
    const fetchMock = vi.fn(async (url: string) => (url.endsWith('/essays.json')
      ? new Response(JSON.stringify({ essays: [{ slug: 'kong-bei-zhi-yong' }] }), { status: 200 })
      : new Response('unavailable', { status: 500 })));
    vi.stubGlobal('fetch', fetchMock);
    const merged: ThemeDynamicPage = { ...ESSAYS, sources: ['https://feed.example/essays.json', 'https://feed.example/more.json'] };
    const fresh = await import('@/lib/seo/dynamic-pages');
    // The item is in a source that was read: it is known. An id held only by the unread one is not pronounced absent.
    expect(await fresh.dynamicPageKnowsItem(merged, 'kong-bei-zhi-yong', ORIGIN)).toBe(true);
    expect(await fresh.dynamicPageKnowsItem(merged, 'does-not-exist', ORIGIN)).toBeNull();
  });

  it('judges from the last good read when a refresh fails, so a page stays known through a blip', async () => {
    let status = 200;
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ essays: [{ slug: 'kong-bei-zhi-yong' }] }), { status }));
    vi.stubGlobal('fetch', fetchMock);
    const fresh = await import('@/lib/seo/dynamic-pages');
    expect(await fresh.dynamicPageKnowsItem(ESSAYS, 'kong-bei-zhi-yong', ORIGIN)).toBe(true);
    // Past the read's ten minutes, a failed refresh keeps the previous document: the page stays known.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 11 * 60 * 1000);
    status = 503;
    expect(await fresh.dynamicPageKnowsItem(ESSAYS, 'kong-bei-zhi-yong', ORIGIN)).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});
