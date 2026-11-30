import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { middleware } from '../middleware';
import { STOREFRONT_LOCALE_HEADER } from '../lib/storefront-locale';

// The root layout owns <html lang> but sits above the [locale] segment, so the
// middleware names the page's language on the request. The pass-through answer
// used to be compared against "yes" while Next.js writes "1", so the header was
// never attached and every translated page was served as lang="en".
const forwardedHeader = (response: Response | null, name: string) =>
  response?.headers.get(`x-middleware-request-${name}`) ?? null;

const page = (path: string) =>
  new NextRequest(`https://shop.example.com${path}`, { headers: { accept: 'text/html' } });

describe('the language of the page, named on the request', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reaches the root layout for every locale the URL carries', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 500 }))));
    for (const [path, locale] of [['/en', 'en'], ['/zh-Hans', 'zh-Hans'], ['/ja/products/demo-card', 'ja'], ['/de/privacy', 'de']]) {
      const response = await middleware(page(path as string));
      expect(response.status, path as string).toBe(200);
      expect(response.headers.get('x-middleware-next'), path as string).toBe('1');
      expect(forwardedHeader(response, STOREFRONT_LOCALE_HEADER), path as string).toBe(locale);
    }
  });

  it('is the store\u2019s default language for a URL without one', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 500 }))));
    const response = await middleware(page('/sitemap.xml'));
    expect(forwardedHeader(response, STOREFRONT_LOCALE_HEADER)).toBe('en');
  });

  it('keeps the headers the request came with', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { status: 500 }))));
    const response = await middleware(new NextRequest('https://shop.example.com/ko', { headers: { accept: 'text/html', 'x-request-id': 'abc' } }));
    expect(forwardedHeader(response, 'x-request-id')).toBe('abc');
    expect(forwardedHeader(response, STOREFRONT_LOCALE_HEADER)).toBe('ko');
  });
});
