import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ThemeDynamicPage } from 'shared/src/types/theme';

/**
 * A theme feed that lives on the storefront's own address: the read carries the passphrase
 * gate's cookie when the storefront is behind one, and nothing extra when it is public.
 */

const gate = vi.hoisted(() => ({ header: {} as Record<string, string> }));
vi.mock('@/lib/cloudflare/gate-cookie', () => ({ gateCookieHeader: async () => gate.header }));

import { loadDynamicPageItems } from '@/lib/seo/dynamic-pages';

const ORIGIN = 'https://shop.example';
const page = (file: string): ThemeDynamicPage => ({ path: '/articles/:id', sources: [`/extensions/themes/shop/article-portal/data/${file}`], items: 'articles', idField: 'id' });

afterEach(() => {
  vi.unstubAllGlobals();
  gate.header = {};
});

describe('a theme feed on the storefront’s own address', () => {
  it('is read with the gate’s cookie when the storefront is behind a passphrase', async () => {
    gate.header = { cookie: 'shop_access=a-ticket' };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ articles: [{ id: '532', title: 'One hundred days' }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const items = await loadDynamicPageItems(page('gated.json'), ORIGIN);

    expect(items).toEqual([{ id: '532', title: 'One hundred days' }]);
    expect(fetchMock).toHaveBeenCalledWith(
      `${ORIGIN}/extensions/themes/shop/article-portal/data/gated.json`,
      expect.objectContaining({ headers: expect.objectContaining({ accept: 'application/json', cookie: 'shop_access=a-ticket' }) }),
    );
  });

  it('is read as before when the storefront is public', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ articles: [{ id: '1' }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await loadDynamicPageItems(page('public.json'), ORIGIN);

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.headers).toEqual({ accept: 'application/json' });
  });
});
