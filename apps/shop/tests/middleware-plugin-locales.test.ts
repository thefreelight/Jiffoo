// i18n plugin locale refresh — BCP-47 script tags

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

import { middleware, resetPluginLocalesForTest } from '../middleware';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function pageRequest(path: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`https://shop.example.com${path}`, {
    headers: {
      accept: 'text/html',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36',
      ...headers,
    },
  });
}

describe('middleware Store Localization (i18n) plugin locale sync', () => {
  beforeEach(() => {
    vi.stubEnv('THEME_APP_PROXY_DISABLED', '1');
    vi.stubEnv('NEXT_PUBLIC_FALLBACK_SUPPORTED_LOCALES', 'en,zh-Hant');
    vi.stubEnv('API_SERVICE_URL', 'https://api.example.com');
    resetPluginLocalesForTest();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    resetPluginLocalesForTest();
  });

  it('fetches enabled locales from the i18n plugin on cold start and routes zh-CN to /zh-Hans', async () => {
    const fetchMock = vi.fn((input: string | URL) => {
      const url = String(input);
      if (url === 'https://api.example.com/api/v1/plugins/i18n/store/locales') {
        return Promise.resolve(
          jsonResponse({
            success: true,
            data: {
              items: [
                { locale: 'en', isDefault: true, isEnabled: true },
                { locale: 'zh-Hans', isDefault: false, isEnabled: true },
                { locale: 'zh-Hant', isDefault: false, isEnabled: true },
                { locale: 'ja', isDefault: false, isEnabled: true },
                { locale: 'ko', isDefault: false, isEnabled: false },
              ],
            },
          }),
        );
      }
      return Promise.resolve(jsonResponse({ success: false }, 404));
    });
    vi.stubGlobal('fetch', fetchMock);

    // First request on a cold isolate must see zh-Hans from the i18n plugin,
    // not the stale en,zh-Hant deployment fallback.
    const rootRes = await middleware(pageRequest('/', { 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' }));
    expect(rootRes.status).toBe(307);
    expect(rootRes.headers.get('location')).toBe('https://shop.example.com/zh-Hans');

    // Safari / macOS Simplified Chinese tag also resolves to /zh-Hans.
    const safariRes = await middleware(pageRequest('/', { 'accept-language': 'zh-Hans-CN,zh-Hans;q=0.9' }));
    expect(safariRes.status).toBe(307);
    expect(safariRes.headers.get('location')).toBe('https://shop.example.com/zh-Hans');

    // Visiting /zh-Hans passes through instead of bouncing to /en.
    const zhHansRes = await middleware(pageRequest('/zh-Hans'));
    expect(zhHansRes.status).toBe(200);
    expect(zhHansRes.headers.get('x-middleware-next')).toBe('1');

    // Disabled locale (/ko) still falls back to the plugin default (/en).
    const disabledRes = await middleware(pageRequest('/ko'));
    expect(disabledRes.status).toBe(307);
    expect(disabledRes.headers.get('location')).toBe('https://shop.example.com/en');

    // Within TTL, the i18n plugin endpoint was queried only once.
    const i18nCalls = fetchMock.mock.calls.filter(([url]) => String(url).includes('/api/v1/plugins/i18n/store/locales'));
    expect(i18nCalls).toHaveLength(1);
  });

  it('honors isDefault from the i18n plugin for visitors with no matching language', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL) => {
        if (String(input).includes('/api/v1/plugins/i18n/store/locales')) {
          return Promise.resolve(
            jsonResponse({
              success: true,
              data: {
                items: [
                  { locale: 'en', isDefault: false, isEnabled: true },
                  { locale: 'zh-Hans', isDefault: true, isEnabled: true },
                ],
              },
            }),
          );
        }
        return Promise.resolve(jsonResponse({ success: false }, 404));
      }),
    );

    const res = await middleware(pageRequest('/', { 'accept-language': 'fr-FR,fr;q=0.9' }));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://shop.example.com/zh-Hans');
  });

  it('falls back to same-origin when API_SERVICE_URL is unset and keeps fallback locales on error', async () => {
    vi.stubEnv('API_SERVICE_URL', '');
    const fetchMock = vi.fn((_input: string | URL) => Promise.resolve(jsonResponse({ success: false }, 503)));
    vi.stubGlobal('fetch', fetchMock);

    const res = await middleware(pageRequest('/', { 'accept-language': 'zh-CN,zh;q=0.9' }));
    expect(res.status).toBe(307);
    expect(res.headers.get('location')).toBe('https://shop.example.com/zh-Hant');
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('https://shop.example.com/api/v1/plugins/i18n/store/locales');
  });
});
