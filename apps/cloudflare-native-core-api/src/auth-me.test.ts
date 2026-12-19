import { describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));

const { authenticateNativeUser, createNativeSession, tryNativeAuth } = await import('./auth');

describe('native shopper auth session status', () => {
  it('returns 401 for an anonymous auth/me request without calling the legacy origin', async () => {
    const proxyRequest = vi.fn();
    const response = await tryNativeAuth(
      new Request('https://api.example/api/v1/auth/me'),
      { DB: { prepare: vi.fn() }, JWT_SECRET: 'test-secret' } as never,
      proxyRequest,
    );
    expect(response?.status).toBe(401);
    await expect(response?.json()).resolves.toMatchObject({ error: { code: 'UNAUTHORIZED' } });
    expect(proxyRequest).not.toHaveBeenCalled();
  });

  it('rejects an existing access token after the account becomes unverified', async () => {
    const user = { id: 'u1', email: 'user@example.com', username: 'user', role: 'USER', avatar: null, emailVerified: true };
    const session = await createNativeSession({ DB: {} as never, JWT_SECRET_VALUE: 'test-secret' } as never, user);
    const token = (session.body.data as { access_token: string }).access_token;
    const first = vi.fn().mockResolvedValue({
      id: 'u1', email: 'new@example.com', username: 'user', role: 'USER', avatar: null,
      email_verified: 0, is_active: 1,
    });
    const request = new Request('https://api.example/api/v1/auth/me', { headers: { authorization: `Bearer ${token}` } });
    const authenticated = await authenticateNativeUser(request, {
      DB: { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first })) })) },
      JWT_SECRET_VALUE: 'test-secret',
    } as never);
    expect(authenticated).toBeNull();
  });

  it('turns malformed refresh tokens into a stable 401 instead of a Worker exception', async () => {
    const response = await tryNativeAuth(
      new Request('https://api.example/api/v1/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refresh_token: 'not-a-jwt' }),
      }),
      { DB: { prepare: vi.fn() }, JWT_SECRET_VALUE: 'test-secret' } as never,
      vi.fn(),
    );
    expect(response?.status).toBe(401);
  });
});

it('keeps account requests and refreshes on the explicit account despite an old guest cookie', async () => {
  const user = { id: 'customer', email: 'user@example.org', username: 'user', role: 'USER', avatar: null, emailVerified: true };
  const guest = { ...user, id: 'guest', email: 'test@guest.bokmoo.invalid', role: 'GUEST' };
  const env = {
    JWT_SECRET_VALUE: 'test-secret',
    DB: { prepare: () => ({ bind: (id: string) => ({ first: async () =>
      ({ ...(id === user.id ? user : guest), is_active: 1, email_verified: 1 }) }) }) },
  } as never;
  const tokens = async (account: typeof user) => (await createNativeSession(env, account)).body.data as { access_token: string; refresh_token: string };
  const old = await tokens(guest);
  const current = await tokens(user);
  const cookie = `auth_token=${old.access_token}; refresh_token=${old.refresh_token}`;
  for (const route of ['promotions/test/claim', 'cart', 'orders']) {
    const request = new Request('https://example.org/api/v1/' + route, { headers: { cookie, authorization: 'Bearer ' + current.access_token } });
    expect((await authenticateNativeUser(request, env))?.id).toBe(user.id);
    request.headers.set('authorization', 'Bearer invalid');
    expect(await authenticateNativeUser(request, env)).toBeNull();
    request.headers.delete('authorization');
    expect((await authenticateNativeUser(request, env))?.id).toBe(guest.id);
  }
  const refreshed = await tryNativeAuth(new Request('https://example.org/api/v1/auth/refresh', {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' },
    body: JSON.stringify({refresh_token: current.refresh_token}),
  }), env, vi.fn());
  expect((await refreshed!.json()).data.user.id).toBe(user.id);
});
