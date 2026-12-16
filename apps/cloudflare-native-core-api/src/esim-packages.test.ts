import { beforeEach, describe, expect, it, vi } from 'vitest';

// Only the customer's sign-in is doubled. The routes, the platform client and
// the responses are real: a switch is sent the way the platform is asked, and a
// refusal comes back as what it means — or not at all as a success.
const { authenticateNativeUser } = vi.hoisted(() => ({ authenticateNativeUser: vi.fn() }));
vi.mock('./auth', () => ({ authenticateNativeUser }));

const { tryNativeEsimPackageSwitch, tryNativeEsimPackages } = await import('./esim-packages');

const CUSTOMER = 'u-customer-1';
const CARD = '76010150';
const KEY = 'boss-key';

/** The platform's own example of one plan on a card (OpenAPI v6, section 6.1). */
const IN_USE = {
  packageId: 'c1f0e2',
  orderNo: 'QW-20261120-6997',
  productName: '[US-1GB-7D] 美国流量包 1GB/7天（美国）',
  sku: 'US-1GB-7D',
  region: { code: 'US', name: '美国', coverage: '', countries: ['US'] },
  quotaMb: 1024, usedMb: 676.5, remainingMb: 347.5, percent: 66,
  validityDays: 7,
  started: true,
  validityRemainingSeconds: 452400,
  expiresAt: '2026-12-16T14:52:00.000+00:00',
  state: 'ACTIVE',
  statusText: '生效中',
  activated: true,
  queuePosition: 0,
  purchasedAt: '2026-11-20T03:27:41.000+00:00',
  startedAt: '2026-12-09T14:52:00.000+00:00',
  endedAt: null,
  canSwitch: false,
  switchHint: '当前生效的就是这个套餐',
};
const QUEUED = {
  packageId: '9d2e71',
  orderNo: 'QW-20261210-1438',
  productName: '[HKMO-1GB-7D] 港澳流量包 1GB/7天（香港/澳门）',
  sku: 'HKMO-1GB-7D',
  region: { code: 'HKMO', name: '香港/澳门', coverage: '', countries: ['HK', 'MO'] },
  quotaMb: 1024, usedMb: 0, remainingMb: 1024, percent: 0,
  validityDays: 7,
  started: false,
  validityRemainingSeconds: null,
  expiresAt: null,
  state: 'PENDING',
  statusText: '排队中',
  activated: false,
  queuePosition: 1,
  purchasedAt: '2026-12-10T04:38:12.000+00:00',
  startedAt: null, endedAt: null,
  canSwitch: true,
  switchHint: '可以切换',
};
const PACKAGES = {
  found: true,
  iccid: CARD,
  realIccid: '8948010000042218057',
  imsi: '260010191724695',
  userId: CUSTOMER,
  card: {
    status: 'ACTIVE',
    state: 'ACTIVE',
    suspended: false,
    expired: false,
    quotaTotalMb: 2048,
    quotaUsedMb: 676.5,
    quotaRemainingMb: 1371.5,
    quotaPercent: 66,
    cutPercent: 95,
    validityDaysTotal: 14,
    firstActivatedAt: '2026-12-09T14:52:00.000+00:00',
    expiresAt: '2026-12-22T01:56:00.000+00:00',
    currentPackageId: 'c1f0e2',
    currentPackageName: '[US-1GB-7D] 美国流量包 1GB/7天（美国）',
    usablePackages: 2,
    checkedAt: '2026-12-11T16:52:00.000+00:00',
  },
  packages: [IN_USE, QUEUED],
  switch: { supported: true, takesEffect: 'IMMEDIATE', needReregister: false, note: '切换只改「用哪个套餐的额度」，卡上始终是同一条通道，不用重新注册网络。' },
};

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };

/** Stands in for the platform and records what it was asked. */
function platform(reply: () => Response): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: Object.fromEntries(headers.entries()),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    });
    return reply();
  }));
  return calls;
}

const ok = (data: unknown) => new Response(JSON.stringify({ resultCode: '10000', resultMsg: '请求成功', data }), { status: 200 });
const refuses = (resultCode: string, resultMsg: string) => new Response(JSON.stringify({ resultCode, resultMsg }), { status: 200 });

/** `null` = a store that has no eSIM platform configured. */
const env = (apiKey: string | null = KEY) => ({
  JWT_SECRET: 'test-secret',
  BOSS_API_KEY: apiKey === null ? undefined : apiKey,
  BOSS_BASE_URL: 'https://boss.example',
}) as never;

async function read(response: Response | null) {
  return {
    status: response?.status ?? 0,
    cacheControl: response?.headers.get('cache-control'),
    body: (await response?.json()) as { success: boolean; data?: unknown; error?: Record<string, unknown> },
  };
}

const list = (card = CARD, query = '') => tryNativeEsimPackages(new Request(`https://shop.example/api/v1/esims/${card}/packages${query}`), env(KEY));
const switchTo = (body: string, card = CARD) => tryNativeEsimPackageSwitch(
  new Request(`https://shop.example/api/v1/esims/${card}/packages/switch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body }),
  env(KEY),
);

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  authenticateNativeUser.mockReset();
  authenticateNativeUser.mockResolvedValue({ id: CUSTOMER, email: 'buyer@example.com' });
});

describe('the plans on one eSIM', () => {
  it('lists what the platform answers for the card in the path and the signed-in customer', async () => {
    const calls = platform(() => ok(PACKAGES));
    const response = await list();
    expect(await read(response)).toEqual({ status: 200, cacheControl: 'no-store', body: { success: true, data: PACKAGES } });
    expect(calls).toEqual([{
      url: `https://boss.example/bs/openapi/sim/packages?iccid=${CARD}&userId=${CUSTOMER}`,
      method: 'GET',
      headers: { 'x-api-key': KEY, 'content-type': 'application/json' },
      body: null,
    }]);
  });

  it('asks about the signed-in customer, never about a customer named in the request', async () => {
    const calls = platform(() => ok(PACKAGES));
    expect((await read(await list(CARD, `?userId=${CUSTOMER}someone-else`))).status).toBe(200);
    expect(calls[0]!.url).toBe(`https://boss.example/bs/openapi/sim/packages?iccid=${CARD}&userId=${CUSTOMER}`);
  });

  it('carries the real ICCID and the IMSI through as the platform gives them', async () => {
    platform(() => ok(PACKAGES));
    const data = (await read(await list())).body.data as { realIccid: string; imsi: string };
    expect(data).toMatchObject({ realIccid: '8948010000042218057', imsi: '260010191724695' });
  });

  it('needs a sign-in, and does not ask the platform without one', async () => {
    const calls = platform(() => ok(PACKAGES));
    authenticateNativeUser.mockResolvedValue(null);
    const response = await read(await list());
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ success: false, error: { code: '1101', message: 'Authentication required' } });
    expect(calls).toEqual([]);
  });

  it('answers not found for a card that is not this customer\u2019s, without saying whether it exists', async () => {
    platform(() => refuses('10404', '资源不存在'));
    expect(await read(await list())).toEqual({
      status: 404,
      cacheControl: 'no-store',
      body: { success: false, error: { code: 'NOT_FOUND', message: 'eSIM not found' } },
    });
  });

  it('answers not found when the platform says the card is not there', async () => {
    platform(() => ok({ ...PACKAGES, found: false, packages: [] }));
    expect((await read(await list())).status).toBe(404);
  });

  it('says the platform could not be read when it cannot be — as on 2026-12-16, when it answered 530', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<!doctype html><html>Cloudflare Tunnel error</html>', { status: 530 })));
    const response = await read(await list());
    expect(response.status).toBe(502);
    expect(response.body).toEqual({
      success: false,
      error: { code: 'UPSTREAM_UNAVAILABLE', message: 'The eSIM platform could not be reached just now', retryable: true },
    });
  });

  it('does not pass the platform\u2019s own words for a refusal it does not know on', async () => {
    platform(() => refuses('10500', '密钥无效或已吊销: key boss-key'));
    const response = await read(await list());
    expect(response.status).toBe(502);
    expect(JSON.stringify(response.body)).not.toContain('boss-key');
    expect(JSON.stringify(response.body)).not.toContain('密钥');
  });

  it('answers not found in a store without the eSIM platform, and asks nothing', async () => {
    const calls = platform(() => ok(PACKAGES));
    const response = await read(await tryNativeEsimPackages(new Request(`https://shop.example/api/v1/esims/${CARD}/packages`), env(null)));
    expect(response.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it('does not ask the platform for a path segment that is not a card number', async () => {
    const calls = platform(() => ok(PACKAGES));
    for (const segment of ['abc', '7601', '123456789012345678901', '%E0%A4%A']) {
      expect((await read(await list(segment))).status, segment).toBe(404);
    }
    expect(calls).toEqual([]);
  });

  it('leaves every other path and method to the handlers after it', async () => {
    const calls = platform(() => ok(PACKAGES));
    for (const [method, path] of [
      ['GET', '/api/v1/esims'],
      ['GET', `/api/v1/esims/${CARD}`],
      ['POST', `/api/v1/esims/${CARD}/packages`],
      ['GET', '/api/v1/esims/70000001'],
    ] as const) {
      expect(await tryNativeEsimPackages(new Request(`https://shop.example${path}`, { method })), method + path).toBeNull();
    }
    expect(calls).toEqual([]);
  });
});

describe('switching the plan in use', () => {
  it('names the plan to the platform by package id, for the card and the signed-in customer', async () => {
    const switched = { ...PACKAGES, code: 'OK', changed: true, fromPackageName: IN_USE.productName, toPackageName: QUEUED.productName };
    const calls = platform(() => ok(switched));
    const response = await read(await switchTo(JSON.stringify({ packageId: '9d2e71' })));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: switched });
    expect(calls).toEqual([{
      url: 'https://boss.example/bs/openapi/sim/switch-package',
      method: 'POST',
      headers: { 'x-api-key': KEY, 'content-type': 'application/json' },
      body: { iccid: CARD, userId: CUSTOMER, packageId: '9d2e71' },
    }]);
  });

  it('names the plan by its order number when that is what the client has', async () => {
    const calls = platform(() => ok({ ...PACKAGES, code: 'OK', changed: true }));
    expect((await read(await switchTo(JSON.stringify({ orderNo: 'QW-20261210-1438' })))).status).toBe(200);
    expect(calls[0]!.body).toEqual({ iccid: CARD, userId: CUSTOMER, orderNo: 'QW-20261210-1438' });
  });

  it('keeps the platform\u2019s "nothing changed" as the success it is', async () => {
    const unchanged = { ...PACKAGES, code: 'NO_CHANGE', changed: false };
    platform(() => ok(unchanged));
    expect(await read(await switchTo(JSON.stringify({ packageId: 'c1f0e2' })))).toEqual({
      status: 200,
      cacheControl: 'no-store',
      body: { success: true, data: unchanged },
    });
  });

  it('never lets the client say whose card it is', async () => {
    const calls = platform(() => ok({ ...PACKAGES, code: 'OK', changed: true }));
    await switchTo(JSON.stringify({ packageId: '9d2e71', userId: 'someone-else', iccid: '76010157' }));
    expect(calls[0]!.body).toEqual({ iccid: CARD, userId: CUSTOMER, packageId: '9d2e71' });
  });

  it('refuses a request that names no plan, and does not ask the platform', async () => {
    const calls = platform(() => ok(PACKAGES));
    for (const body of ['', '{', '[]', '"9d2e71"', '{}', '{"packageId":"  "}', '{"packageId":9}', JSON.stringify({ packageId: 'x'.repeat(129) })]) {
      const response = await read(await switchTo(body));
      expect(response.status, JSON.stringify(body)).toBe(400);
      expect(response.body).toEqual({
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'Name the plan to switch to by packageId or orderNo' },
      });
    }
    expect(calls).toEqual([]);
  });

  it('is not a success when the platform is still settling the card', async () => {
    platform(() => refuses('20014', '系统正在处理这张卡，请稍后重试'));
    const response = await read(await switchTo(JSON.stringify({ packageId: '9d2e71' })));
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      success: false,
      error: {
        code: 'PACKAGE_SWITCH_BUSY',
        message: 'The eSIM platform is settling this eSIM\u2019s usage. Send the same request again in a few seconds.',
        retryable: true,
      },
    });
    expect(response.body.data).toBeUndefined();
  });

  it('says a used-up or expired plan cannot be switched to, and that asking again will not help', async () => {
    platform(() => refuses('20015', '套餐已用完或已过期'));
    const response = await read(await switchTo(JSON.stringify({ packageId: '9d2e71' })));
    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      success: false,
      error: { code: 'PACKAGE_NOT_SWITCHABLE', message: 'That plan is used up or expired, so it cannot be switched to.', retryable: false },
    });
  });

  it('answers not found when the card is not this customer\u2019s or the plan is not on it', async () => {
    platform(() => refuses('10404', '资源不存在'));
    const response = await read(await switchTo(JSON.stringify({ packageId: 'no-such-plan' })));
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ success: false, error: { code: 'NOT_FOUND', message: 'eSIM not found' } });
  });

  it('says the platform could not be reached when it cannot be, such as during the 2026-12-16 outage', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Cloudflare Tunnel error', { status: 530 })));
    const response = await read(await switchTo(JSON.stringify({ packageId: '9d2e71' })));
    expect(response.status).toBe(502);
    expect(response.body).toEqual({
      success: false,
      error: { code: 'UPSTREAM_UNAVAILABLE', message: 'The eSIM platform could not be reached just now', retryable: true },
    });
  });

  it('needs a sign-in, and does not ask the platform without one', async () => {
    const calls = platform(() => ok(PACKAGES));
    authenticateNativeUser.mockResolvedValue(null);
    expect((await read(await switchTo(JSON.stringify({ packageId: '9d2e71' })))).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('leaves every other path and method to the handlers after it', async () => {
    const calls = platform(() => ok(PACKAGES));
    const request = (method: 'GET' | 'POST' | 'PUT', path: string) =>
      tryNativeEsimPackageSwitch(new Request(`https://shop.example${path}`, method === 'GET' ? { method } : { method, body: '{}' }), env(KEY));
    expect(await request('GET', `/api/v1/esims/${CARD}/packages/switch`)).toBeNull();
    expect(await request('PUT', `/api/v1/esims/${CARD}/packages/switch`)).toBeNull();
    expect(await request('POST', `/api/v1/esims/${CARD}/packages`)).toBeNull();
    // The route is this one's once the path says so; a path segment that is no card number is answered, not passed on.
    expect((await request('POST', '/api/v1/esims/abc/packages/switch'))?.status).toBe(404);
    expect(calls).toEqual([]);
  });
});
