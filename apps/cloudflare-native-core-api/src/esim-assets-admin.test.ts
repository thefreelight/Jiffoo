import { beforeEach, describe, expect, it, vi } from 'vitest';

// Only the administrator's sign-in is doubled. The route, the platform client
// and the response are real: a quota figure is shown the way it reaches the
// caller, or not at all.
const { authenticateNativeAdmin } = vi.hoisted(() => ({ authenticateNativeAdmin: vi.fn() }));
vi.mock('./auth', () => ({ authenticateNativeAdmin, authenticateNativeUser: vi.fn() }));
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
vi.mock('./smtp', () => ({ sendSmtpEmail: vi.fn(async () => '<sent@test.local>') }));

const { tryNativeEsimAssets, tryNativeAdminEsimAssets } = await import('./esim-assets');

const CUSTOMER = 'u-customer-1';
/** One eSIM as the platform answers `my-esims`: its plan, and the quota of every plan on it together.
 *  The figures are the ones the platform's own documentation shows for this answer. */
const ASSET = {
  iccid: '70000001',
  userId: CUSTOMER,
  status: 'ACTIVE',
  sourceOrderNo: 'QW-20260000-0001',
  currentPackage: '中国大陆流量包 1GB/7天（中国大陆（国际漫游出口））',
  label: '',
  quotaTotalMb: 2048,
  quotaUsedMb: 676.5,
  quotaExpiresAt: '2026-12-22T01:56:05.000+00:00',
  quotaState: 'EXPIRED',
};
/** An eSIM never used yet: the platform gives no expiry before its first use. */
const FRESH = { iccid: '70000002', userId: CUSTOMER, status: 'ACTIVE', currentPackage: '日本流量包 3GB/15天', quotaTotalMb: 3072, quotaUsedMb: 0, quotaExpiresAt: null, quotaState: 'NOT_ACTIVATED' };

const ADMIN = { id: 'u-admin', email: 'admin@example.com', username: 'admin', role: 'ADMIN' };
const env = (apiKey: string | undefined) => ({ JWT_SECRET: 'test-secret', BOSS_API_KEY: apiKey, BOSS_BASE_URL: 'https://boss.example' }) as never;

function platform(...assets: unknown[]) {
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    return new Response(JSON.stringify({ resultCode: '10000', resultMsg: 'ok', data: assets }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return calls;
}

const adminRead = async (userId: string, options: { apiKey?: string } = {}) => {
  const response = await tryNativeAdminEsimAssets(
    new Request(`https://api.example/api/v1/admin/users/${userId}/esims`),
    env('apiKey' in options ? options.apiKey : 'boss-key'),
  );
  return {
    status: response?.status ?? 0,
    cacheControl: response?.headers.get('cache-control'),
    body: (await response?.json()) as { success: boolean; data?: { items: unknown[] }; error?: { code: string } },
  };
};

beforeEach(() => {
  vi.unstubAllGlobals();
  authenticateNativeAdmin.mockReset();
  authenticateNativeAdmin.mockResolvedValue(ADMIN);
});

describe('an administrator reads a customer\'s eSIMs', () => {
  it('answers each eSIM with its plan and its quota, as the platform reports it', async () => {
    const calls = platform(ASSET, FRESH);
    const read = await adminRead(CUSTOMER);
    expect(read.status).toBe(200);
    expect(read.body).toEqual({ success: true, data: { items: [ASSET, FRESH] } });
    // Asked about the customer named in the path, and about no one else.
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://boss.example/bs/openapi/my-esims?userId=${CUSTOMER}`);
    expect(read.body.data?.items?.[0]).toMatchObject({ quotaTotalMb: 2048, quotaUsedMb: 676.5, quotaState: 'EXPIRED', quotaExpiresAt: '2026-12-22T01:56:05.000+00:00' });
    // Never cached: the quota of an hour ago is not the quota now.
    expect(read.cacheControl).toBe('no-store');
  });

  it('answers nothing to read where the customer holds no eSIM', async () => {
    platform();
    expect(await adminRead('u-nobody')).toMatchObject({ status: 200, cacheControl: 'no-store', body: { success: true, data: { items: [] } } });
  });

  it('is refused without an administrator', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    authenticateNativeAdmin.mockResolvedValue(null);
    const read = await adminRead(CUSTOMER);
    expect(read.status).toBe(401);
    expect(read.body.error?.code).toBe('UNAUTHORIZED');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is refused for an administrator who may not read customers', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    authenticateNativeAdmin.mockResolvedValue({ ...ADMIN, role: 'SUPPORT_AGENT' });
    const read = await adminRead(CUSTOMER);
    expect(read.status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers that there is nothing to read while the store has no eSIM platform', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const read = await adminRead(CUSTOMER, { apiKey: undefined });
    expect(read.status).toBe(404);
    expect(read.body.error?.code).toBe('NOT_FOUND');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails the read when the platform cannot be read, rather than saying the customer holds nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('bad gateway', { status: 502 })));
    const read = await adminRead(CUSTOMER);
    expect(read.status).toBe(502);
    expect(read.body).toEqual({ success: false, error: { code: 'UPSTREAM_UNAVAILABLE', message: 'The eSIM platform could not be read just now' } });
  });

  it('leaves every other path and method to the handlers after it', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    for (const [method, path] of [
      ['GET', '/api/v1/admin/users'],
      ['GET', `/api/v1/admin/users/${CUSTOMER}`],
      ['POST', `/api/v1/admin/users/${CUSTOMER}/esims`],
      ['GET', `/api/v1/admin/users/${CUSTOMER}/esims/70000001`],
      ['GET', `/api/v1/admin/orders/o-1/esims`],
    ] as const) {
      expect(await tryNativeAdminEsimAssets(new Request(`https://api.example${path}`, { method }), env('boss-key')), method + path).toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('the customer\'s own eSIM library', () => {
  it('carries each eSIM\'s quota as the platform reports it', async () => {
    const { authenticateNativeUser } = await import('./auth');
    vi.mocked(authenticateNativeUser).mockResolvedValue({ id: CUSTOMER } as never);
    platform(ASSET);
    const response = await tryNativeEsimAssets(new Request('https://api.example/api/v1/esims'), env('boss-key'));
    const body = (await response?.json()) as { success: boolean; data?: { items: unknown[] } };
    expect(body).toEqual({ success: true, data: { items: [ASSET] } });
    expect(body.data?.items?.[0]).toMatchObject({ quotaTotalMb: 2048, quotaUsedMb: 676.5, quotaState: 'EXPIRED' });
  });
});
