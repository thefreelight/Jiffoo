// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '../../app/api/[[...path]]/route';

const bindingFetch = vi.hoisted(() => vi.fn(async (_request: Request) => Response.json({ success: true })));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => ({ env: { CORE_SERVICE: { fetch: bindingFetch } } }),
}));

function pluginPagesRequest() {
  return new NextRequest('http://localhost:3002/api/v1/admin/plugin-pages', {
    headers: { Cookie: 'session=test', Authorization: 'Bearer administrator' },
  });
}

describe('Admin Core transport selection', () => {
  beforeEach(() => {
    bindingFetch.mockClear();
    vi.stubEnv('API_SERVICE_URL', 'http://127.0.0.1:3001');
    vi.stubEnv('ADMIN_URL', 'http://localhost:3002');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('keeps the Cloudflare service binding and its request behavior', async () => {
    vi.stubEnv('JIFFOO_DEPLOYMENT', undefined);
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);

    expect((await GET(pluginPagesRequest())).status).toBe(200);
    expect(fetcher).not.toHaveBeenCalled();
    const request = bindingFetch.mock.calls[0][0];
    expect(request.url).toBe('http://127.0.0.1:3001/api/v1/admin/plugin-pages');
    expect(request.headers.get('cookie')).toBe('session=test');
  });

  it('uses the self-hosted gateway policy without losing bearer authentication', async () => {
    vi.stubEnv('JIFFOO_DEPLOYMENT', 'self-hosted');
    const fetcher = vi.fn(async (_url: URL, _init: RequestInit) => Response.json({ success: true }));
    vi.stubGlobal('fetch', fetcher);

    expect((await GET(pluginPagesRequest())).status).toBe(200);
    expect(bindingFetch).not.toHaveBeenCalled();
    const [url, init] = fetcher.mock.calls[0];
    expect(url.pathname).toBe('/api/v1/admin/plugin-pages');
    expect((init.headers as Headers).get('cookie')).toBeNull();
    expect((init.headers as Headers).get('authorization')).toBe('Bearer administrator');
  });
});
