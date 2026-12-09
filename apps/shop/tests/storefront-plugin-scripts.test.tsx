import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The scripts the storefront carries for the plugins switched on for this store: read from the
// Core API, kept briefly, never trusted beyond a path on this origin under a plugin's routes.
vi.mock('@/lib/server-api-url', () => ({ resolveServerApiOrigin: vi.fn(async () => 'https://api.shop.example') }));

import { StorefrontPluginScripts } from '@/components/storefront-plugin-scripts';
import { isStorefrontPluginScript, resetStorefrontPluginScriptsCache, storefrontPluginScripts } from '@/lib/storefront-plugin-scripts';

const respond = (status: number, payload: unknown) =>
  vi.fn(async () => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } }));

describe('storefrontPluginScripts', () => {
  let clock: number;

  beforeEach(() => {
    resetStorefrontPluginScriptsCache();
    clock = Date.UTC(2026, 11, 10, 4);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('reads the list from the Core API', async () => {
    vi.stubGlobal('fetch', respond(200, { success: true, data: { scripts: [{ src: '/api/v1/extensions/plugin/one/a.js' }] } }));
    expect(await storefrontPluginScripts({ apiOrigin: 'https://api.shop.example/', now: () => clock })).toEqual(['/api/v1/extensions/plugin/one/a.js']);
    expect(fetch).toHaveBeenCalledWith('https://api.shop.example/api/v1/storefront/plugin-scripts', expect.objectContaining({ cache: 'no-store' }));
  });

  it('carries a path on this origin under one plugin\u2019s routes, once each, and nothing else', async () => {
    expect(isStorefrontPluginScript('/api/v1/extensions/plugin/some-plugin/store/tracker.js?v=0.0.1')).toBe(true);
    for (const src of [
      '/api/v1/extensions/plugin/some-plugin/',
      '/api/v1/extensions/plugin/some-plugin/a/../b.js',
      '/api/v1/extensions/plugin/some-plugin/a"onload="b',
      'https://cdn.example/a.js',
      '//cdn.example/a.js',
      '/api/v1/products',
      '/plugins/some-plugin/a.js',
    ]) {
      expect(isStorefrontPluginScript(src)).toBe(false);
    }
    expect(isStorefrontPluginScript(undefined)).toBe(false);

    vi.stubGlobal('fetch', respond(200, { success: true, data: { scripts: [
      { src: '/api/v1/extensions/plugin/one/a.js' },
      { src: '/api/v1/extensions/plugin/one/a.js' },
      { src: 'https://cdn.example/b.js' },
      { src: '/api/v1/extensions/plugin/two/c.js' },
      ...Array.from({ length: 20 }, (_unused, index) => ({ src: `/api/v1/extensions/plugin/many/${index}.js` })),
    ] } }));
    const scripts = await storefrontPluginScripts({ apiOrigin: 'https://api.shop.example', now: () => clock });
    // The list is cut to what a store can carry before anything is left out: twelve answers in,
    // of which one is a repeat and one a foreign address.
    expect(scripts).toHaveLength(10);
    expect(scripts.slice(0, 3)).toEqual(['/api/v1/extensions/plugin/one/a.js', '/api/v1/extensions/plugin/two/c.js', '/api/v1/extensions/plugin/many/0.js']);
  });

  it('is empty when the answer is missing or unreadable', async () => {
    const answers = [
      respond(500, { success: false }),
      respond(404, { success: false }),
      respond(200, { success: true, data: {} }),
      respond(200, { success: true, data: { scripts: 'none' } }),
      vi.fn(async () => new Response('not json', { status: 200 })),
      vi.fn(async () => { throw new Error('connection refused'); }),
    ];
    for (const answer of answers) {
      resetStorefrontPluginScriptsCache();
      vi.stubGlobal('fetch', answer);
      expect(await storefrontPluginScripts({ apiOrigin: 'https://api.shop.example', now: () => clock })).toEqual([]);
    }
  });

  it('asks once per cache window', async () => {
    vi.stubGlobal('fetch', respond(200, { success: true, data: { scripts: [{ src: '/api/v1/extensions/plugin/one/a.js' }] } }));
    expect(await storefrontPluginScripts({ apiOrigin: 'https://api.shop.example', now: () => clock })).toHaveLength(1);
    clock += 29_000;
    expect(await storefrontPluginScripts({ apiOrigin: 'https://api.shop.example', now: () => clock })).toHaveLength(1);
    expect(fetch).toHaveBeenCalledTimes(1);

    clock += 2_000;
    vi.stubGlobal('fetch', respond(200, { success: true, data: { scripts: [] } }));
    expect(await storefrontPluginScripts({ apiOrigin: 'https://api.shop.example', now: () => clock })).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('gives up after a short wait instead of holding the page', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })));
      const answer = storefrontPluginScripts({ apiOrigin: 'https://api.shop.example', now: () => clock });
      await vi.advanceTimersByTimeAsync(1500);
      expect(await answer).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('StorefrontPluginScripts', () => {
  // React puts an async script in the document's head, wherever it was rendered.
  const carried = () => Array.from(document.querySelectorAll('script[src^="/api/v1/extensions/plugin/"], script[src^="https://cdn.example"]'));

  beforeEach(() => {
    for (const script of carried()) script.remove();
  });
  afterEach(cleanup);

  it('puts one script on the page for each address it is given', () => {
    render(
      <StorefrontPluginScripts scripts={['/api/v1/extensions/plugin/one/a.js?v=1', '/api/v1/extensions/plugin/two/b.js']} />,
    );
    const scripts = carried();
    expect(scripts.map((script) => script.getAttribute('src'))).toEqual(['/api/v1/extensions/plugin/one/a.js?v=1', '/api/v1/extensions/plugin/two/b.js']);
    for (const script of scripts) {
      expect(script.hasAttribute('async')).toBe(true);
      expect(script.closest('head')).not.toBeNull();
    }
  });

  it('renders nothing when there is nothing to carry, and leaves out an address it would not carry', () => {
    render(<StorefrontPluginScripts scripts={[]} />);
    expect(carried()).toEqual([]);
    // (A fresh address: React keeps one script instance per address for the document's life.)
    render(<StorefrontPluginScripts scripts={['https://cdn.example/a.js', '/api/v1/extensions/plugin/two/c.js']} />);
    expect(carried().map((script) => script.getAttribute('src'))).toEqual(['/api/v1/extensions/plugin/two/c.js']);
  });
});
