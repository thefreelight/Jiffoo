import { afterEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { createElement } from 'react';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { DocumentShell } from '../components/document-shell';
import DocumentRoot from '../components/document-root';
import StorefrontRoot from '../app/(storefront)/layout';
import PaymentRoot from '../app/(payment)/layout';
import { proxy } from '../proxy';
import { locales } from '../lib/locale';

const requestHeaders = vi.hoisted(() => ({ value: new Headers() }));
const bootstrap = vi.hoisted(() => ({ storeName: 'Example Store', theme: null as { darkAvailable: boolean } | null }));
const brand = vi.hoisted(() => ({ id: 'default' }));
vi.mock('server-only', () => ({}));
vi.mock('nuqs/adapters/next/app', () => ({ NuqsAdapter: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../components/ui/sonner', () => ({ Toaster: () => null }));
vi.mock('next/headers', () => ({ headers: async () => requestHeaders.value }));
vi.mock('storefront-build-brand', () => ({ storefrontBrand: brand }));
vi.mock('../lib/server-bootstrap', () => ({ shopBootstrap: async () => ({ context: { storeName: bootstrap.storeName, defaultLocale: 'zh-Hant' }, slots: null, theme: bootstrap.theme }) }));
afterEach(() => { vi.restoreAllMocks(); bootstrap.theme = null; bootstrap.storeName = 'Example Store'; brand.id = 'default'; });

it('uses Bokmoo base colors only when a V2 theme is absent', async () => {
  brand.id = 'bokmoo';
  for (const root of [StorefrontRoot, PaymentRoot]) {
    bootstrap.theme = null;
    const withoutTheme = renderToStaticMarkup(await root({ children: 'Brand' }));
    expect(withoutTheme).toContain('data-storefront-brand-base="bokmoo"');
    expect(withoutTheme).toContain('data-storefront-brand="bokmoo"');
    bootstrap.theme = { darkAvailable: false };
    const withTheme = renderToStaticMarkup(await root({ children: 'Brand' }));
    expect(withTheme).not.toContain('data-storefront-brand-base');
    expect(withTheme).toContain('data-storefront-brand="bokmoo"');
  }
});

it('uses system color mode only with the active theme dark-availability marker', async () => {
  requestHeaders.value = new Headers({ 'x-shop-locale': 'en' });
  for (const darkAvailable of [true, false]) {
    bootstrap.theme = { darkAvailable };
    const html = renderToStaticMarkup(await DocumentRoot({ children: 'Color mode' }));
    expect(html).toContain('data-color-mode="system"');
    expect(html).toContain(`data-shop-dark-available="${darkAvailable}"`);
  }
});

it('A document roots render the route language for storefront and payment in every locale', async () => {
  for (const locale of locales) {
    for (const suffix of ['', '/checkout']) {
      const response = proxy(new NextRequest(`http://shop.local/${locale}${suffix}`, {
        headers: { 'x-shop-locale': 'spoofed' },
      }));
      expect(response.headers.get('x-middleware-request-x-shop-locale')).toBe(locale);
      requestHeaders.value = new Headers({ 'x-shop-locale': locale });
      const root = suffix ? PaymentRoot : StorefrontRoot;
      expect(renderToStaticMarkup(await root({ children: 'Document content' })))
        .toBe(`<html lang="${locale}" data-color-mode="system" data-shop-dark-available="false"><head><title>Example Store</title></head><body>Document content</body></html>`);
    }
  }
});

it('B nonlocalized documents use the store language and discard a spoofed route language', async () => {
  const response = proxy(new NextRequest('http://shop.local/missing', { headers: { 'x-shop-locale': 'en' } }));
  expect(response.headers.get('x-middleware-request-x-shop-locale')).toBeNull();
  requestHeaders.value = new Headers();
  expect(renderToStaticMarkup(await DocumentRoot({ children: 'Not found' })))
    .toBe('<html lang="zh-Hant" data-color-mode="system" data-shop-dark-available="false"><head><title>Example Store</title></head><body>Not found</body></html>');
});

it('C the initial document language is the server value despite a different pathname or a nonlocale store-default route', async () => {
  for (const [language, pathname] of [['en', '/zh-Hans'], ['zh-Hans', '/en'], ['zh-Hant', '/missing']] as const) {
    expect(renderToStaticMarkup(createElement(PathnameContext.Provider, { value: pathname },
      createElement(DocumentShell, { locale: language }, 'Initial content'))))
      .toBe(`<html lang="${language}" data-color-mode="system"><head></head><body>Initial content</body></html>`);
  }
  requestHeaders.value = new Headers();
  expect(renderToStaticMarkup(createElement(PathnameContext.Provider, { value: '/en' },
    await DocumentRoot({ children: 'Store default content' }))))
    .toBe('<html lang="zh-Hant" data-color-mode="system" data-shop-dark-available="false"><head><title>Example Store</title></head><body>Store default content</body></html>');
});

it('renders the current store name as escaped title text in both document roots', async () => {
  bootstrap.storeName = 'Store </title><script>alert("title")</script> & Friends';
  requestHeaders.value = new Headers({ 'x-shop-locale': 'en' });
  for (const root of [StorefrontRoot, PaymentRoot]) {
    const html = renderToStaticMarkup(await root({ children: 'Store content' }));
    expect(html).toContain('<head><title>Store &lt;/title&gt;&lt;script&gt;alert(&quot;title&quot;)&lt;/script&gt; &amp; Friends</title></head>');
    expect(html).not.toContain('<script>');
  }
});
