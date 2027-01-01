import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const transport = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('../lib/core-transport', () => ({ shopApi: transport }));

import { POST } from '../app/bff/[...path]/route';
import { ACCESS_COOKIE, REFRESH_COOKIE, allowedBffRoute } from '../lib/auth-contract';

const origin = 'https://shop.example.org';
const issued = { access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 600 };
function call(operation: string, data: Record<string, unknown>, cookie = '', from = origin) {
  const path = 'auth/passkeys/' + operation;
  return POST(new NextRequest(origin + '/bff/' + path, {
    method: 'POST', headers: { Origin: from, 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify(data),
  }), { params: Promise.resolve({ path: path.split('/') }) });
}

beforeEach(() => { vi.stubEnv('STOREFRONT_URL', origin); });
afterEach(() => { vi.unstubAllEnvs(); transport.mockReset(); });

describe('Shop passkey boundary', () => {
  it('allows only six POST operations, all requiring the storefront origin', async () => {
    for (const route of ['login/options', 'login/verify', 'register/options', 'register/verify', 'list', 'remove']) {
      expect(allowedBffRoute('POST', '/auth/passkeys/' + route)).toBe(true);
      expect(allowedBffRoute('GET', '/auth/passkeys/' + route)).toBe(false);
      expect((await call(route, {}, '', 'https://untrusted.example')).status).toBe(403);
    }
    expect((await call('register', {})).status).toBe(404);
    expect(transport).not.toHaveBeenCalled();
  });

  it('pins shop scope and origin, excludes existing identity, then issues HTTP-only cookies and strips secrets', async () => {
    transport.mockResolvedValueOnce(Response.json({ success: true, data: { ...issued, token: 'legacy', user: { id: 'buyer' } } }));
    const response = await call('login/verify', { surface: 'admin', transactionId: 'tx', credential: { id: 'key' } }, 'shop_access=old');
    const [path, token, init] = transport.mock.calls[0];
    expect(path).toBe('/auth/passkeys/login/verify');
    expect(token).toBeUndefined();
    expect(new Headers(init.headers).get('origin')).toBe(origin);
    expect(JSON.parse(init.body)).toEqual({ surface: 'shop', transactionId: 'tx', credential: { id: 'key' } });
    expect(response.cookies.get(ACCESS_COOKIE)).toMatchObject({ value: issued.access_token, httpOnly: true, secure: true });
    expect(response.cookies.get(REFRESH_COOKIE)).toMatchObject({ value: issued.refresh_token, httpOnly: true, secure: true });
    expect(response.headers.get('cache-control')).toContain('no-store');
    expect(await response.json()).toEqual({ success: true, data: { expires_in: 600, user: { id: 'buyer' } } });
  });

  it('rejects malformed login responses before establishing a session', async () => {
    transport.mockResolvedValueOnce(Response.json({ success: true, data: { access_token: 'not-a-session' } }));
    const response = await call('login/verify', {});
    expect(response.status).toBe(502);
    expect(response.cookies.has(ACCESS_COOKIE)).toBe(false);
  });

  it('requires authentication before listing or mutating credentials', async () => {
    for (const route of ['register/options', 'register/verify', 'list', 'remove']) {
      expect((await call(route, {})).status).toBe(401);
    }
    expect(transport).not.toHaveBeenCalled();
    transport.mockResolvedValueOnce(Response.json({ success: true, data: { passkeys: [] } }));
    expect((await call('list', {}, 'shop_access=signed-in')).status).toBe(200);
    expect(transport.mock.calls[0][1]).toBe('signed-in');
  });

  it('renews the customer session before a protected operation and never retries an invalid password', async () => {
    transport.mockResolvedValueOnce(Response.json({ success: true, data: issued }))
      .mockResolvedValueOnce(Response.json({ success: false, error: { code: 'INVALID_PASSWORD' } }, { status: 403 }));
    const response = await call('remove', { id: 'key', password: 'incorrect' }, 'shop_refresh=old-refresh');
    expect(response.status).toBe(403);
    expect(transport.mock.calls.map(([path]) => path)).toEqual(['/auth/refresh', '/auth/passkeys/remove']);
    expect(transport.mock.calls[1][1]).toBe(issued.access_token);
    expect(response.cookies.get(ACCESS_COOKIE)?.value).toBe(issued.access_token);
  });
});
