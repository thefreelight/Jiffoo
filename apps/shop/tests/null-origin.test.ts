import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createRequire } from 'node:module';
import path from 'node:path';
import inventory from '../../../scripts/cookie-route-inventory.json';
vi.mock('server-only', () => ({}));
import * as bff from '../app/bff/[...path]/route';
import { allowedBffRoute } from '../lib/auth-contract';
import { proxy } from '../proxy';
import { GET as assetGet, HEAD as assetHead } from '../app/api/v1/plugin-assets/[installationId]/[zipHash]/[...path]/route';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe('Shop opaque-origin cookie isolation inventory', () => {
  it('does not offer the retired order write through the BFF', () => {
    expect(allowedBffRoute('POST', '/orders')).toBe(false);
    expect(allowedBffRoute('GET', '/orders')).toBe(true);
  });
  it.each(inventory.shopBff)('%s %s rejects cookies and Bearer before any Core call', async (method, path) => {
    vi.stubEnv('STOREFRONT_URL', 'http://127.0.0.1:3003');
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect(allowedBffRoute(method, path)).toBe(true);
    const handle = bff[method as keyof typeof bff];
    for (const credentials of [{ Cookie: 'shop_access=access; shop_refresh=refresh' }, { Authorization: 'Bearer ordinary-token' }] as Record<string, string>[]) {
      const request = new NextRequest(`http://127.0.0.1:3003/bff${path}`, {
        method, headers: { Origin: 'null', ...credentials, 'Content-Type': 'text/plain' },
        ...(!['GET', 'HEAD'].includes(method) ? { body: '{}' } : {}),
      });
      const response = await handle(request, { params: Promise.resolve({ path: path.slice(1).split('/') }) });
      expect(response.status).toBe(403);
      expect(response.headers.get('set-cookie')).toBeNull();
      expect((await response.json()).error.code).toBe('INVALID_ORIGIN');
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each(inventory.shopSsr)('%s blocks null Origin before SSR cookie reads', path => {
    for (const locale of ['en', 'zh-Hans', 'zh-Hant']) {
      for (const credential of [{ Cookie: 'shop_access=access' }, { Authorization: 'Bearer ordinary-token' }] as Record<string, string>[]) {
        const response = proxy(new NextRequest(`http://127.0.0.1:3003${path.replace('/en', `/${locale}`)}`, {
          headers: { Origin: 'null', ...credential },
        }));
        expect(response.status).toBe(403);
        expect(response.headers.get('x-middleware-next')).toBeNull();
        expect(response.headers.get('set-cookie')).toBeNull();
      }
    }
  });
  it.each(inventory.localCookieForwardingRewrites)('%s cannot forward cookies through local rewrite proxies', path => {
    const response = proxy(new NextRequest(`http://127.0.0.1:3003${path}`, {
      method: 'POST', headers: { Origin: 'null', Cookie: 'shop_access=private', 'Content-Type': 'text/plain' }, body: 'simple',
    }));
    expect(response.status).toBe(403);
    expect(response.headers.get('x-middleware-next')).toBeNull();
  });
  it.each(inventory.nullOriginGatewayException)('keeps the null-origin gateway exception %s open for Core', path => {
    const response = proxy(new NextRequest(`http://127.0.0.1:3003${path}`, {
      method: 'POST', headers: { Origin: 'null', Cookie: 'shop_access=private', 'Content-Type': 'text/plain' }, body: 'proof',
    }));
    expect(response.status).not.toBe(403);
    expect(response.headers.get('x-middleware-next')).toBe('1');
  });
});
it.each(['GET', 'HEAD'])('Shop guest public image %s keeps token-only identity', method => {
  const response = proxy(new NextRequest('http://127.0.0.1:3003/api/v1/plugin-public-files/12345678-1234-4123-8123-123456789abc?token=signed', {
    method, headers: { Origin: 'null', Cookie: 'shop_access=private', Authorization: 'Bearer private' },
  }));
  expect(response.status).toBe(200);
  expect(response.headers.get('x-middleware-request-cookie')).toBeNull();
  expect(response.headers.get('x-middleware-request-authorization')).toBeNull();
  expect(response.headers.get('x-middleware-request-x-shop-return-path')).toBeNull();
});
it.each(['POST', 'PUT', 'DELETE'])('Shop rejects public-file %s outside exact read methods', method => {
  const response = proxy(new NextRequest('http://127.0.0.1:3003/api/v1/plugin-public-files/12345678-1234-4123-8123-123456789abc?token=signed', { method, headers: { Origin: 'null' } }));
  expect(response.status).toBe(403);
});
it.each(['GET', 'HEAD'])('Shop %s asset transport strips identity and preserves only a configured public Host', async method => {
  vi.stubEnv('API_SERVICE_URL', 'http://127.0.0.1:3001');
  vi.stubEnv('STOREFRONT_URL', 'http://127.0.0.1:3003');
  const fetcher = vi.fn(async () => new Response(method === 'HEAD' ? null : 'module', { headers: {
    'Access-Control-Allow-Origin': '*', 'Set-Cookie': 'untrusted=private', 'Access-Control-Allow-Credentials': 'true',
  } }));
  vi.stubGlobal('fetch', fetcher);
  const request = new NextRequest(`http://127.0.0.1:3003/api/v1/plugin-assets/instance/${'a'.repeat(64)}/app.js`, {
    method, headers: { Host: '127.0.0.1:3003', Origin: 'null', Cookie: 'shop_access=private', Authorization: 'Bearer private' },
  });
  expect(proxy(request).status).toBe(200);
  const response = await (method === 'GET' ? assetGet : assetHead)(request);
  expect(response.status).toBe(200);
  const outgoing = (fetcher.mock.calls[0] as unknown as [URL, RequestInit])[1].headers as Headers;
  expect(outgoing.get('host')).toBeNull();
  expect(outgoing.get('x-forwarded-host')).toBe('127.0.0.1:3003');
  expect(outgoing.get('cookie')).toBeNull();
  expect(outgoing.get('authorization')).toBeNull();
  expect(response.headers.get('set-cookie')).toBeNull();
  expect(response.headers.get('access-control-allow-credentials')).toBeNull();
});
it('routes only the existing plugin gateway and private file APIs to Core before the storefront catch-all', async () => {
  vi.stubEnv('API_SERVICE_URL', 'http://127.0.0.1:3011/core');
  const require = createRequire(path.resolve('package.json'));
  const config = require('./next.config.js');
  const rewrites = await config.rewrites();
  const gateway = '/api/v1/extensions/plugin/:slug/api/:path*';
  const storage = '/api/v1/plugin-storage/:slug/:path+';
  const privateFile = '/api/v1/plugin-files/:id';
  expect(rewrites.afterFiles.filter((rule: { source: string }) => rule.source.startsWith('/api/v1/'))).toEqual([
    { source: gateway, destination: `http://127.0.0.1:3011/core${gateway}` },
    { source: storage, destination: `http://127.0.0.1:3011/core${storage}` },
    {
      source: `${privateFile}([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})`,
      destination: `http://127.0.0.1:3011/core${privateFile}`,
    },
  ]);
  expect(rewrites.fallback).toEqual([
    { source: '/api/v1/:path*', destination: 'http://127.0.0.1:3011/core/api/v1/:path*' },
  ]);
});
