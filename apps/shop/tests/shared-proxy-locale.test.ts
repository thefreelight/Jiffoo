// i18n plugin locale refresh — BCP-47 script tags

import { describe, expect, it } from 'vitest';
import type { NextRequest } from 'next/server';
import {
  LOCALE_COOKIE,
  handleLocaleRedirect,
  matchLocaleFromAcceptLanguage,
  type ProxyConfig,
} from 'shared/src/proxy';

const CONFIG: ProxyConfig = {
  target: 'shop',
  defaultLocale: 'en',
  locales: ['en', 'zh-Hant'],
};

function makeRequest(
  pathname: string,
  options: { cookieLocale?: string; acceptLanguage?: string } = {},
): NextRequest {
  const headers = new Headers();
  if (options.acceptLanguage) {
    headers.set('accept-language', options.acceptLanguage);
  }
  const cookies = new Map<string, { name: string; value: string }>();
  if (options.cookieLocale) {
    cookies.set(LOCALE_COOKIE, { name: LOCALE_COOKIE, value: options.cookieLocale });
  }

  const nextUrl = new URL(`https://shop.example.com${pathname}`);
  const nextUrlWithClone = Object.assign(nextUrl, {
    clone: () => new URL(nextUrl.toString()),
  });

  return {
    nextUrl: nextUrlWithClone,
    headers,
    cookies: { get: (name: string) => cookies.get(name) },
  } as unknown as NextRequest;
}

describe('matchLocaleFromAcceptLanguage', () => {
  it('matches an exact supported tag', () => {
    expect(matchLocaleFromAcceptLanguage('en-US,en;q=0.9', CONFIG.locales)).toBe('en');
    expect(matchLocaleFromAcceptLanguage('zh-Hant', CONFIG.locales)).toBe('zh-Hant');
  });

  it('falls back to the base language of a supported locale', () => {
    expect(matchLocaleFromAcceptLanguage('zh-CN,zh;q=0.9', CONFIG.locales)).toBe('zh-Hant');
    expect(matchLocaleFromAcceptLanguage('zh', CONFIG.locales)).toBe('zh-Hant');
  });

  it('honors q-value ordering', () => {
    expect(
      matchLocaleFromAcceptLanguage('fr;q=1.0,zh-Hant;q=0.6,en;q=0.3', CONFIG.locales),
    ).toBe('zh-Hant');
  });

  it('returns undefined for unsupported languages or missing headers', () => {
    expect(matchLocaleFromAcceptLanguage('fr,de;q=0.5', CONFIG.locales)).toBeUndefined();
    expect(matchLocaleFromAcceptLanguage(null, CONFIG.locales)).toBeUndefined();
    expect(matchLocaleFromAcceptLanguage(undefined, CONFIG.locales)).toBeUndefined();
  });
});

describe('matchLocaleFromAcceptLanguage with multi-variant stores', () => {
  const TRILINGUAL: ProxyConfig = {
    target: 'shop',
    defaultLocale: 'en',
    locales: ['en', 'zh-Hans', 'zh-Hant'],
  };

  it('routes Simplified-Chinese browsers to zh-Hans', () => {
    expect(matchLocaleFromAcceptLanguage('zh-CN,zh;q=0.9', TRILINGUAL.locales)).toBe('zh-Hans');
    expect(matchLocaleFromAcceptLanguage('zh-Hans-CN,zh-Hans;q=0.9', ['en', 'zh-Hant', 'zh-Hans'])).toBe('zh-Hans');
  });

  it('routes Traditional-Chinese regions to zh-Hant', () => {
    expect(matchLocaleFromAcceptLanguage('zh-TW,zh;q=0.9', TRILINGUAL.locales)).toBe('zh-Hant');
    expect(matchLocaleFromAcceptLanguage('zh-HK', TRILINGUAL.locales)).toBe('zh-Hant');
    expect(matchLocaleFromAcceptLanguage('zh-Hant-TW,zh-Hant;q=0.9', TRILINGUAL.locales)).toBe('zh-Hant');
    expect(matchLocaleFromAcceptLanguage('zh-Hant-HK,zh-Hant;q=0.9', TRILINGUAL.locales)).toBe('zh-Hant');
  });

  it('routes bare zh to the store-first zh variant', () => {
    expect(matchLocaleFromAcceptLanguage('zh', TRILINGUAL.locales)).toBe('zh-Hans');
  });

  it('redirects to the region-picked locale path', () => {
    const response = handleLocaleRedirect(
      makeRequest('/', { acceptLanguage: 'zh-TW,zh;q=0.9' }),
      TRILINGUAL,
    );
    expect(response?.headers.get('location')).toBe('https://shop.example.com/zh-Hant');
  });
});

describe('handleLocaleRedirect', () => {
  it('redirects first-time visitors to their browser language without persisting it', () => {
    const response = handleLocaleRedirect(
      makeRequest('/', { acceptLanguage: 'zh-CN,zh;q=0.9,en;q=0.8' }),
      CONFIG,
    );

    expect(response?.status).toBe(307);
    expect(response?.headers.get('location')).toBe('https://shop.example.com/zh-Hant');
    expect(response?.cookies.get(LOCALE_COOKIE)).toBeUndefined();
  });

  it('redirects to the persisted locale cookie before consulting the browser language', () => {
    const response = handleLocaleRedirect(
      makeRequest('/products', { cookieLocale: 'zh-Hant', acceptLanguage: 'en-US' }),
      CONFIG,
    );

    expect(response?.status).toBe(307);
    expect(response?.headers.get('location')).toBe(
      'https://shop.example.com/zh-Hant/products',
    );
  });

  it('falls back to the default locale when nothing matches', () => {
    const response = handleLocaleRedirect(
      makeRequest('/products', { acceptLanguage: 'fr-FR,fr;q=0.9' }),
      CONFIG,
    );

    expect(response?.headers.get('location')).toBe('https://shop.example.com/en/products');
  });

  it('passes locale-prefixed paths through without setting cookies', () => {
    expect(handleLocaleRedirect(makeRequest('/zh-Hant/products'), CONFIG)).toBeNull();
  });

  it('leaves skipped paths untouched', () => {
    expect(
      handleLocaleRedirect(makeRequest('/api/v1/store/context'), CONFIG),
    ).toBeNull();
  });
});
