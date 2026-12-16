import { afterEach, describe, expect, it, vi } from 'vitest';
import { Kuaidi100NativeProvider, signKuaidi100 } from './shipping-providers';

const authenticateNativeAdmin = vi.fn();
const authenticateNativeUser = vi.fn();
const getNativePluginConfig = vi.fn();
vi.mock('./auth', () => ({ authenticateNativeAdmin, authenticateNativeUser }));
vi.mock('./plugin-settings', () => ({ getNativePluginConfig }));

const { tryNativeShipping } = await import('./shipping');

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function fullCloudConfig(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    config: {
      mode: 'live',
      kuaidi100Enabled: true,
      kuaidi100Key: 'kd-key',
      kuaidi100Secret: 'kd-secret',
      kuaidi100Customer: 'kd-cust',
      kuaidi100ApiBaseUrl: 'https://kd100.relay.example/api-base',
      kuaidi100PollBaseUrl: 'https://kd100.relay.example/poll-base',
      kuaidi100CallbackUrl: 'https://api.example.com/api/v1/extensions/plugin/shipping/api/admin/webhooks/kuaidi100',
      kuaidi100CallbackSalt: 'kd-salt',
      kuaidi100PrinterSiid: 'E31G-SIID-888',
      kuaidi100DefaultCarrier: 'sf',
      kuaidi100PartnerId: 'SF-MONTHLY-01',
      kuaidi100TempId: 'TEMP-76x130',
      kuaidi100PayType: 'MONTHLY',
      kuaidi100ExpType: '标准快递',
      kuaidi100SenderName: 'Bokmoo仓',
      kuaidi100SenderMobile: '13800138000',
      kuaidi100SenderAddress: '广东省深圳市南山区科技园 1 号',
      kuaidi100DefaultCargo: '蓝牙卡',
      ...overrides,
    },
  };
}

describe('Kuaidi100NativeProvider reprintLabel and cancelLabel', () => {
  it('calls pollBase/printapi/printtask.do with method=printOld and valid signature', async () => {
    const fetchMock = vi.fn(async () => Response.json({ result: true, returnCode: '200', message: '复打成功' }));
    const provider = new Kuaidi100NativeProvider(
      { key: 'kd-key', secret: 'kd-secret', pollBaseUrl: 'https://kd100.relay.example/poll-base' },
      fetchMock,
      () => 1700000000000,
    );
    const result = await provider.reprintLabel({ taskId: 'TASK-001', siid: 'E31G-SIID-888' });
    expect(result).toMatchObject({ result: true, returnCode: '200' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://kd100.relay.example/poll-base/printapi/printtask.do');
    const params = new URLSearchParams(String(init.body));
    expect(params.get('method')).toBe('printOld');
    const rawParam = params.get('param') ?? '';
    expect(JSON.parse(rawParam)).toEqual({ taskId: 'TASK-001', siid: 'E31G-SIID-888' });
    expect(params.get('sign')).toBe(signKuaidi100(rawParam, '1700000000000', 'kd-key', 'kd-secret'));
  });

  it('calls apiBase/label/order with method=cancel', async () => {
    const fetchMock = vi.fn(async () => Response.json({ result: true, returnCode: '200', message: '取消成功' }));
    const provider = new Kuaidi100NativeProvider(
      { key: 'kd-key', secret: 'kd-secret', apiBaseUrl: 'https://kd100.relay.example/api-base' },
      fetchMock,
      () => 1700000000005,
    );
    await provider.cancelLabel({ kuaidicom: 'shunfeng', kuaidinum: 'SF1234567890123', partnerId: 'SF-MONTHLY-01' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://kd100.relay.example/api-base/label/order');
    const params = new URLSearchParams(String(init.body));
    expect(params.get('method')).toBe('cancel');
  });
});

describe('Cloudflare-native E31G cloud print routes', () => {
  it('exposes cloudPrint readiness and missing fields on GET /admin/ship-form', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1' });
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: { kuaidi100Enabled: true, kuaidi100Key: 'kd-key' },
    });
    const incomplete = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/ship-form'), { DB: {} } as never);
    expect(incomplete?.status).toBe(200);
    const incompleteBody = await incomplete?.json() as { data: { cloudPrint: { ready: boolean; missingFields: string[] } } };
    expect(incompleteBody.data.cloudPrint.ready).toBe(false);
    expect(incompleteBody.data.cloudPrint.missingFields).toContain('kuaidi100PrinterSiid');
    expect(incompleteBody.data.cloudPrint.missingFields).toContain('kuaidi100Secret');

    getNativePluginConfig.mockResolvedValue(fullCloudConfig());
    const ready = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/ship-form'), { DB: {} } as never);
    expect(ready?.status).toBe(200);
    await expect(ready?.json()).resolves.toMatchObject({
      success: true,
      data: {
        cloudPrint: {
          enabled: true,
          ready: true,
          missingFields: [],
          printerSiid: 'E31G-SIID-888',
          defaultCarrierCode: 'sf',
          senderConfigured: true,
        },
      },
    });
  });

  it('prints via relay apiBase, creates shipment, updates order, subscribes tracking, and replays idempotently', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1' });
    getNativePluginConfig.mockResolvedValue(fullCloudConfig());

    const calls: Array<{ url: string; body: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: String(init?.body ?? '') });
      if (url.includes('/label/order')) {
        return Response.json({
          result: true,
          returnCode: '200',
          message: '提交成功',
          data: { kuaidinum: 'SF1234567890123', taskId: 'TASK-E31G-99' },
        });
      }
      return Response.json({ result: true, returnCode: '200', message: '提交成功' });
    });
    vi.stubGlobal('fetch', fetchMock);

    const orderPayload = {
      id: 'ord-cn-1',
      status: 'PAID',
      items: [{ productId: 'prod-card-1', productKind: 'goods', productName: 'Bokmoo 蓝牙卡', quantity: 2 }],
      shippingAddress: {
        name: '王小明',
        phone: '13900139000',
        country: 'CN',
        state: '上海市',
        city: '浦东新区',
        line1: '张江路 88 号',
      },
    };
    let labelRow: { request_hash: string; state: string; response_json: string | null; external_order_id?: string | null; tracking_number?: string | null } | null = null;
    let subscribed = false;
    const batchStatements: unknown[] = [];

    const db = {
      batch: vi.fn(async (stmts: unknown[]) => {
        batchStatements.push(...stmts);
        return stmts.map(() => ({ success: true, meta: { changes: 1 } }));
      }),
      prepare: vi.fn((sql: string) => ({
        bind: (...args: unknown[]) => ({
          sql,
          args,
          first: async () => {
            if (sql.includes('FROM native_order_snapshots')) {
              return { payload: JSON.stringify(orderPayload), user_id: 'user-1', status: 'PAID' };
            }
            if (sql.includes("operation = 'tracking.subscribe'")) {
              return subscribed ? { state: 'COMPLETED' } : null;
            }
            if (sql.includes('FROM native_shipping_provider_orders')) {
              return labelRow;
            }
            if (sql.includes('FROM native_shipments')) return null;
            return null;
          },
          run: async () => {
            if (sql.includes('INSERT OR IGNORE INTO native_shipping_provider_orders')) {
              if (labelRow) return { meta: { changes: 0 } };
              labelRow = { request_hash: String(args[5]), state: 'PROCESSING', response_json: null };
              return { meta: { changes: 1 } };
            }
            if (sql.includes("UPDATE native_shipping_provider_orders SET state = 'COMPLETED'")) {
              labelRow = {
                ...labelRow!,
                state: 'COMPLETED',
                external_order_id: String(args[0]),
                tracking_number: String(args[1]),
                response_json: String(args[2]),
              };
              return { meta: { changes: 1 } };
            }
            if (sql.includes("'tracking.subscribe'")) {
              subscribed = true;
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 1 } };
          },
        }),
      })),
    };

    const makeReq = () => new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/orders/ord-cn-1/cloud-print', {
      method: 'POST',
      body: JSON.stringify({ remark: '请尽快送达' }),
    });

    const first = await tryNativeShipping(makeReq(), { DB: db } as never);
    expect(first?.status).toBe(200);
    const firstJson = await first?.json() as { data: Record<string, unknown> };
    expect(firstJson.data).toMatchObject({
      orderId: 'ord-cn-1',
      carrierCode: 'sf',
      kuaidicom: 'shunfeng',
      trackingNumber: 'SF1234567890123',
      taskId: 'TASK-E31G-99',
      siid: 'E31G-SIID-888',
      shipped: true,
      replayed: false,
      trackingSubscribed: true,
    });
    expect(calls[0]?.url).toBe('https://kd100.relay.example/api-base/label/order');
    const sentParam = JSON.parse(new URLSearchParams(calls[0]!.body).get('param') ?? '{}') as Record<string, unknown>;
    expect(sentParam).toMatchObject({
      printType: 'CLOUD',
      siid: 'E31G-SIID-888',
      kuaidicom: 'shunfeng',
      partnerId: 'SF-MONTHLY-01',
      tempId: 'TEMP-76x130',
      payType: 'MONTHLY',
      cargo: 'Bokmoo 蓝牙卡×2',
      recMan: { name: '王小明', mobile: '13900139000', printAddr: '上海市浦东新区张江路 88 号' },
      sendMan: { name: 'Bokmoo仓', mobile: '13800138000', printAddr: '广东省深圳市南山区科技园 1 号' },
    });
    expect(calls[1]?.url).toBe('https://kd100.relay.example/poll-base/poll');
    expect(batchStatements.length).toBeGreaterThan(0);

    // Second click replays the label without re-calling /label/order
    const second = await tryNativeShipping(makeReq(), { DB: db } as never);
    expect(second?.status).toBe(200);
    await expect(second?.json()).resolves.toMatchObject({
      success: true,
      data: { replayed: true, trackingNumber: 'SF1234567890123', taskId: 'TASK-E31G-99' },
    });
    expect(calls.filter((c) => c.url.includes('/label/order'))).toHaveLength(1);
  });

  it('rejects cancelled orders and eSIM orders before calling Kuaidi100', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1' });
    getNativePluginConfig.mockResolvedValue(fullCloudConfig());
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const dbWithOrder = (payload: Record<string, unknown>) => ({
      prepare: vi.fn(() => ({
        bind: vi.fn(() => ({
          first: vi.fn(async () => ({ payload: JSON.stringify(payload), user_id: 'u1', status: String(payload.status) })),
        })),
      })),
    });

    const cancelled = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/orders/ord-1/cloud-print', {
      method: 'POST', body: JSON.stringify({}),
    }), { DB: dbWithOrder({ id: 'ord-1', status: 'CANCELLED', items: [] }) } as never);
    expect(cancelled?.status).toBe(409);

    const esim = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/orders/ord-2/cloud-print', {
      method: 'POST', body: JSON.stringify({}),
    }), { DB: dbWithOrder({ id: 'ord-2', status: 'PAID', items: [{ productId: 'boss-SG-1GB-7D' }] }) } as never);
    expect(esim?.status).toBe(409);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reprints via /admin/providers/kuaidi100/reprint using the configured E31G siid and relay pollBase', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1' });
    getNativePluginConfig.mockResolvedValue(fullCloudConfig());
    const fetchMock = vi.fn(async () => Response.json({ result: true, returnCode: '200', message: '复打成功' }));
    vi.stubGlobal('fetch', fetchMock);

    const response = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/providers/kuaidi100/reprint', {
      method: 'POST',
      body: JSON.stringify({ taskId: 'TASK-E31G-99' }),
    }), { DB: {} } as never);
    expect(response?.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://kd100.relay.example/poll-base/printapi/printtask.do');
    const sentParam = JSON.parse(new URLSearchParams(String(init.body)).get('param') ?? '{}') as Record<string, unknown>;
    expect(sentParam).toEqual({ taskId: 'TASK-E31G-99', siid: 'E31G-SIID-888' });
  });
});
