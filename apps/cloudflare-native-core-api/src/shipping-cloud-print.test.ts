import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildKuaiMaiPickupLabelXml, extractKuaidi100BorderOrderMeta, Kuaidi100NativeProvider, KuaiMaiNativeProvider, md5Hex, signKuaidi100, signKuaiMai } from './shipping-providers';

const authenticateNativeAdmin = vi.fn();
const authenticateNativeUser = vi.fn();
const getNativePluginConfig = vi.fn();
vi.mock('./auth', () => ({ authenticateNativeAdmin, authenticateNativeUser }));
vi.mock('./plugin-settings', () => ({ getNativePluginConfig }));

const { processNativeDomesticShipmentTracking, tryNativeShipping } = await import('./shipping');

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

  it('matches KuaiMai official doc MD5 signature and bridges Kuaidi100 IMAGE into KuaiMai E31G', async () => {
    expect(signKuaiMai({
      timestamp: '2020-10-10 15:29:29',
      sn: 'KM118MW',
      appId: '123456',
      empty: '',
      sign: 'ignored',
    }, 'abc')).toBe(md5Hex('abcappId123456snKM118MWtimestamp2020-10-10 15:29:29abc').toLowerCase());

    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1' });
    getNativePluginConfig.mockResolvedValue(fullCloudConfig({
      kuaidi100PrinterSiid: '',
      kuaimaiEnabled: true,
      kuaimaiAppId: 'km-app-1',
      kuaimaiAppSecret: 'km-secret-1',
      kuaimaiDeviceSn: 'KME31G-SN-01',
      kuaimaiDeviceKey: 'KME31G-KEY-01',
      kuaimaiLabelWidthMm: 76,
      kuaimaiLabelHeightMm: 130,
    }));

    const calls: Array<{ url: string; body: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: String(init?.body ?? '') });
      if (url.includes('/label/order')) {
        return Response.json({
          result: true,
          returnCode: '200',
          data: {
            kuaidinum: 'SF8888777766661',
            taskId: 'TASK-IMG-88',
            imgBase64: JSON.stringify(['iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB']),
          },
        });
      }
      if (url.includes('cloud.kuaimai.com/api/cloud/print/tsplXmlWrite')) {
        return Response.json({ status: true, data: { jobIds: ['KM-JOB-88'] } });
      }
      if (url.includes('cloud.kuaimai.com/api/cloud/device/bindDevice')) {
        return Response.json({ status: true, data: { sn: 'KME31G-SN-01' } });
      }
      if (url.includes('cloud.kuaimai.com/api/cloud/device/batchStatus')) {
        return Response.json({ status: true, data: [{ sn: 'KME31G-SN-01', status: 'ONLINE', deviceStatus: 0 }] });
      }
      return Response.json({ result: true, returnCode: '200', message: '提交成功' });
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. ship-form selects kuaimai as defaultMode
    const form = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/ship-form'), { DB: {} } as never);
    await expect(form?.json()).resolves.toMatchObject({
      success: true,
      data: {
        cloudPrint: {
          defaultMode: 'kuaimai',
          browser: { ready: true },
          kuaimai: { enabled: true, ready: true, deviceSn: 'KME31G-SN-01' },
        },
      },
    });

    // 2. bindDevice and batchStatus work via native provider routes
    const bindRes = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/providers/kuaimai/bind', {
      method: 'POST', body: JSON.stringify({}),
    }), { DB: {} } as never);
    expect(bindRes?.status).toBe(200);
    const statusRes = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/providers/kuaimai/status', {
      method: 'POST', body: JSON.stringify({}),
    }), { DB: {} } as never);
    await expect(statusRes?.json()).resolves.toMatchObject({
      success: true,
      data: { status: true, data: [{ sn: 'KME31G-SN-01', status: 'ONLINE' }] },
    });

    // 3. cloud-print calls Kuaidi100 IMAGE then pushes TSPL XML image to KuaiMai E31G
    const orderPayload = {
      id: 'ord-km-1',
      status: 'PAID',
      items: [{ productId: 'prod-1', productKind: 'goods', productName: 'Bokmoo 卡', quantity: 1 }],
      shippingAddress: { name: '李四', phone: '13800138001', country: 'CN', state: '广东省', city: '深圳市', line1: '科苑路 1 号' },
    };
    let labelRow: { request_hash: string; state: string; response_json: string | null } | null = null;
    const db = {
      batch: vi.fn(async (stmts: unknown[]) => stmts.map(() => ({ success: true, meta: { changes: 1 } }))),
      prepare: vi.fn((sql: string) => ({
        bind: (...args: unknown[]) => ({
          first: async () => {
            if (sql.includes('FROM native_order_snapshots')) return { payload: JSON.stringify(orderPayload), user_id: 'u1', status: 'PAID' };
            if (sql.includes("operation = 'tracking.subscribe'")) return null;
            if (sql.includes('FROM native_shipping_provider_orders')) return labelRow;
            return null;
          },
          run: async () => {
            if (sql.includes('INSERT OR IGNORE INTO native_shipping_provider_orders')) {
              labelRow = { request_hash: String(args[5]), state: 'PROCESSING', response_json: null };
            } else if (sql.includes("UPDATE native_shipping_provider_orders SET state = 'COMPLETED'")) {
              labelRow = { ...labelRow!, state: 'COMPLETED', response_json: String(args[2]) };
            }
            return { meta: { changes: 1 } };
          },
        }),
      })),
    };

    const printRes = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/orders/ord-km-1/cloud-print', {
      method: 'POST', body: JSON.stringify({}),
    }), { DB: db } as never);
    expect(printRes?.status).toBe(200);
    await expect(printRes?.json()).resolves.toMatchObject({
      success: true,
      data: {
        printMode: 'kuaimai',
        trackingNumber: 'SF8888777766661',
        kuaimaiSn: 'KME31G-SN-01',
        kuaimaiDispatched: true,
        kuaimaiJobIds: ['KM-JOB-88'],
        kuaimaiError: null,
        labelImages: ['iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'],
        shipped: true,
      },
    });
    const kmCall = calls.find((c) => c.url.includes('tsplXmlWrite'));
    expect(kmCall).toBeDefined();
    expect(JSON.parse(kmCall!.body)).toMatchObject({
      appId: 'km-app-1',
      sn: 'KME31G-SN-01',
      xmlStr: "<page><render width='76' height='130' direction='0'><img x='0' y='0'>iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB</img></render></page>",
    });

    // 4. Direct KuaiMaiNativeProvider error surfaces cleanly
    const kmProvider = new KuaiMaiNativeProvider(
      { appId: 'a', appSecret: 'b' },
      async () => Response.json({ status: false, code: 4015, message: '签名错误' }),
    );
    await expect(kmProvider.batchStatus(['SN1'])).rejects.toMatchObject({ code: '4015' });
  });

  it('resolves multi-carrier profiles and built-in 76x130 tempIds for sf, yunda, and jd', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1' });
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: {
        mode: 'live',
        kuaidi100Enabled: true,
        kuaidi100Key: 'kd-key',
        kuaidi100Secret: 'kd-secret',
        kuaidi100SenderName: 'Bokmoo仓',
        kuaidi100SenderMobile: '13800138000',
        kuaidi100SenderAddress: '广东省深圳市南山区科技园 1 号',
        kuaidi100CarrierAccountsJson: JSON.stringify({
          sf: { partnerId: 'SF-M-01', payType: 'MONTHLY', expType: '顺丰标快' },
          yunda: { partnerId: 'YD-P-01', partnerKey: 'YD-KEY-01' },
          jd: { partnerId: 'JD-P-01', partnerKey: 'JD-KEY-01' },
        }),
      },
    });
    const formRes = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/ship-form'), { DB: {} } as never);
    await expect(formRes?.json()).resolves.toMatchObject({
      success: true,
      data: {
        cloudPrint: {
          browser: { ready: true },
          carrierProfiles: {
            sf: { configured: true, tempId: 'fm_76130_standard_SZQHBDWL', payType: 'MONTHLY', expType: '顺丰标快' },
            yunda: { configured: true, tempId: '60d48922c7cbaa001441d3ab' },
            jd: { configured: true, tempId: '60acf369f4602900133763fa' },
          },
        },
      },
    });
  });

  it('orders Kuaidi100 aggregated pickup (bOrder) without partnerId, prints 76x130 label to KuaiMai E31G, and marks shipped', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1' });
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: {
        mode: 'live',
        kuaidi100Enabled: true,
        kuaidi100Key: 'kd-key',
        kuaidi100Secret: 'kd-secret',
        kuaidi100PollBaseUrl: 'https://kd100.relay.example/poll-base',
        kuaidi100CallbackUrl: 'https://api.example/api/v1/extensions/plugin/shipping/api/admin/webhooks/kuaidi100',
        kuaidi100SenderName: 'Bokmoo仓',
        kuaidi100SenderMobile: '13800138000',
        kuaidi100SenderAddress: '广东省深圳市南山区科技园 1 号',
        kuaimaiEnabled: true,
        kuaimaiAppId: 'km-app',
        kuaimaiAppSecret: 'km-sec',
        kuaimaiDeviceSn: 'KME31G25220050',
      },
    });

    const calls: Array<{ url: string; body: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, body: String(init?.body ?? '') });
      if (url.includes('borderapi.do')) {
        return Response.json({
          result: true,
          returnCode: '200',
          data: {
            taskId: 'BO-1',
            kuaidinum: 'JDVA99887766554',
            eOrder: JSON.stringify([{ kuaidinum: 'JDVA99887766554', bulkpen: '上海-浦东-12' }]),
          },
        });
      }
      if (url.includes('tsplXmlWrite')) {
        return Response.json({ status: true, data: { jobIds: ['KM-BO-1'] } });
      }
      return Response.json({ result: true, returnCode: '200', message: '提交成功' });
    });
    vi.stubGlobal('fetch', fetchMock);

    const orderPayload = {
      id: 'ord-bo-1',
      status: 'PAID',
      items: [{ productId: 'prod-1', productKind: 'goods', productName: 'Bokmoo 卡', quantity: 1 }],
      shippingAddress: { name: '王五', phone: '13900139000', country: 'CN', state: '上海市', city: '浦东新区', line1: '张江路 88 号' },
    };
    let pickupRow: { request_hash: string; state: string; response_json: string | null } | null = null;
    const db = {
      batch: vi.fn(async (stmts: unknown[]) => stmts.map(() => ({ success: true, meta: { changes: 1 } }))),
      prepare: vi.fn((sql: string) => ({
        bind: (...args: unknown[]) => ({
          first: async () => {
            if (sql.includes('FROM native_order_snapshots')) return { payload: JSON.stringify(orderPayload), user_id: 'u1', status: 'PAID' };
            if (sql.includes("operation = 'tracking.subscribe'")) return null;
            if (sql.includes('FROM native_shipping_provider_orders')) return pickupRow;
            return null;
          },
          run: async () => {
            if (sql.includes('INSERT OR IGNORE INTO native_shipping_provider_orders')) {
              pickupRow = { request_hash: String(args[5]), state: 'PROCESSING', response_json: null };
            } else if (sql.includes("UPDATE native_shipping_provider_orders SET state = 'COMPLETED'")) {
              pickupRow = { ...pickupRow!, state: 'COMPLETED', response_json: String(args[2]) };
            }
            return { meta: { changes: 1 } };
          },
        }),
      })),
    };

    const res = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/orders/ord-bo-1/pickup-print', {
      method: 'POST',
      body: JSON.stringify({ carrierCode: 'jd', payMode: 'offline', weightKg: 0.5, returnType: '' }),
    }), { DB: db } as never);
    expect(res?.status).toBe(200);
    await expect(res?.json()).resolves.toMatchObject({
      success: true,
      data: {
        carrierCode: 'jd',
        kuaidicom: 'jd',
        payMode: 'offline',
        printMode: 'kuaimai',
        trackingNumber: 'JDVA99887766554',
        bulkpen: '上海-浦东-12',
        kuaimaiDispatched: true,
        kuaimaiJobIds: ['KM-BO-1'],
        shipped: true,
      },
    });
    const kmCall = calls.find((c) => c.url.includes('tsplXmlWrite'));
    expect(kmCall).toBeDefined();
    expect(JSON.parse(kmCall!.body).xmlStr).toContain('上海-浦东-12');
    expect(JSON.parse(kmCall!.body).xmlStr).toContain('JDVA99887766554');
  });

  it('auto-populates SF Express serviceType and 2h CST pickup window for borderapi.do', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1' });
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: {
        kuaidi100Enabled: true,
        kuaidi100Key: 'kd-key',
        kuaidi100Secret: 'kd-secret',
        kuaidi100SenderName: '发件仓',
        kuaidi100SenderMobile: '13800138000',
        kuaidi100SenderAddress: '广东省深圳市南山区粤海街道白石路3818号',
        kuaidi100PickupPayMode: 'online',
      },
    });
    const borderParams: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/order/borderapi.do')) {
        const form = new URLSearchParams(String(init?.body ?? ''));
        const method = form.get('method');
        const param = JSON.parse(form.get('param') ?? '{}');
        borderParams.push({ method, ...param });
        if (method === 'price') {
          return Response.json({ result: true, returnCode: '200', data: { price: '12.00', serviceType: '顺丰标快' } });
        }
        return Response.json({ result: true, returnCode: '200', data: { taskId: 'sf-task-1', kuaidinum: 'SF1234567890' } });
      }
      return Response.json({ result: true, returnCode: '200' });
    }));

    const quoteRes = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/pickup-quotes', {
      method: 'POST',
      body: JSON.stringify({ recAddr: '上海市浦东新区张江路88号', carriers: ['sf'] }),
    }), { DB: {} } as never);
    expect(quoteRes?.status).toBe(200);
    expect(borderParams[0]).toMatchObject({ method: 'price', kuaidicom: 'shunfeng', serviceType: '顺丰标快' });

    const db = {
      prepare: vi.fn(() => ({
        bind: () => ({
          first: async () => null,
          run: async () => ({ meta: { changes: 1 } }),
        }),
      })),
    };
    const manualRes = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/pickup-print', {
      method: 'POST',
      body: JSON.stringify({
        carrierCode: 'sf',
        printMode: 'none',
        recMan: { name: '张三', mobile: '13900139000', printAddr: '上海市浦东新区张江路88号' },
      }),
    }), { DB: db } as never);
    expect(manualRes?.status).toBe(200);
    expect(borderParams[1]).toMatchObject({
      method: 'bOrder',
      kuaidicom: 'shunfeng',
      serviceType: '顺丰标快',
    });
    expect(String(borderParams[1]!.pickupStartTime)).toMatch(/^\d{4}-\d{2}-\d{2} (09|1\d|20):00$/);
    expect(String(borderParams[1]!.pickupEndTime)).toMatch(/^\d{4}-\d{2}-\d{2} (1[1-9]|2[0-2]):00$/);
  });

  it('queries Yunyang aggregated channels (including SF/JD) and places order + prints to KuaiMai E31G', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1' });
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: {
        yunyangEnabled: true,
        yunyangAppId: 'yy-app-id-32chars',
        yunyangAppKey: 'yy-app-key-36chars',
        kuaidi100SenderName: '光明仓',
        kuaidi100SenderMobile: '13800138000',
        kuaidi100SenderAddress: '广东省深圳市光明区光明街道金融街3B302',
        kuaimaiEnabled: true,
        kuaimaiAppId: 'km-app',
        kuaimaiAppSecret: 'km-sec',
        kuaimaiDeviceSn: 'KME31G25220050',
      },
    });
    const yyCalls: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('api.yunyangwl.com/api/wuliu/openService')) {
        const body = JSON.parse(String(init?.body ?? '{}'));
        yyCalls.push(body);
        if (body.serviceCode === 'CHECK_CHANNEL_INTELLECT') {
          return Response.json({
            code: '1',
            message: '成功',
            result: [
              { channelId: 'ch-sf-1', channel: '顺丰全国渠道YT（标快）', tagCode: 6, tagType: '顺丰', totalFreight: 10.8, originalPrice: 12 },
              { channelId: 'ch-jd-1', channel: '京东小件特惠渠道Q', tagCode: 1, tagType: '京东', totalFreight: 6.2, originalPrice: 11 },
              { channelId: 'ch-yto-1', channel: '圆通YT', tagCode: 3, tagType: '圆通', totalFreight: 4.9, originalPrice: 8 },
            ],
          });
        }
        if (body.serviceCode === 'ADD_BILL_INTELLECT') {
          return Response.json({
            code: '1',
            message: 'SF998877665544',
            result: {
              waybill: 'SF998877665544',
              shopbill: 'YYSHOP-001',
              freight: '10.80',
              distributeCode: '755-NS-08',
              targetCenterName: '深圳南山',
              siteName: '招商网点',
            },
          });
        }
      }
      if (url.includes('cloud.kuaimai.com/api/cloud/print/tsplXmlWrite')) {
        return Response.json({ status: true, code: 0, data: { jobIds: ['KM-YY-1'] } });
      }
      return Response.json({ code: '1' });
    }));

    const quoteRes = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/pickup-quotes', {
      method: 'POST',
      body: JSON.stringify({ recAddr: '深圳市南山区招商街道文竹园23栋501', platform: 'yunyang' }),
    }), { DB: {} } as never);
    expect(quoteRes?.status).toBe(200);
    await expect(quoteRes?.json()).resolves.toMatchObject({
      success: true,
      data: {
        platform: 'yunyang',
        quotes: [
          { carrierCode: 'yto', price: 4.9, channelId: 'ch-yto-1' },
          { carrierCode: 'jd', price: 6.2, channelId: 'ch-jd-1' },
          { carrierCode: 'sf', price: 10.8, originalPrice: 12, channelId: 'ch-sf-1' },
        ],
      },
    });
    expect(yyCalls[0]).toMatchObject({ serviceCode: 'CHECK_CHANNEL_INTELLECT', appid: 'yy-app-id-32chars' });

    const db = {
      prepare: vi.fn(() => ({
        bind: () => ({
          first: async () => null,
          run: async () => ({ meta: { changes: 1 } }),
        }),
      })),
    };
    const orderRes = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/pickup-print', {
      method: 'POST',
      body: JSON.stringify({
        platform: 'yunyang',
        channelId: 'ch-sf-1',
        carrierCode: 'sf',
        printMode: 'kuaimai',
        recMan: { name: '舒素', mobile: '15013707538', printAddr: '深圳市南山区招商街道文竹园23栋501' },
      }),
    }), { DB: db } as never);
    expect(orderRes?.status).toBe(200);
    await expect(orderRes?.json()).resolves.toMatchObject({
      success: true,
      data: {
        platform: 'yunyang',
        carrierCode: 'sf',
        trackingNumber: 'SF998877665544',
        bulkpen: '755-NS-08',
        kuaimaiDispatched: true,
        kuaimaiJobIds: ['KM-YY-1'],
      },
    });
  });

  it('extracts lowercase eorder bulkpen/pkgName and renders full 8-dot/mm KuaiMai standard waybill XML', () => {
    const meta = extractKuaidi100BorderOrderMeta({
      result: true,
      data: {
        kuaidinum: '313149891659073',
        taskId: 'TASK-YD-1',
        eorder: JSON.stringify({
          pkgName: '深圳-同城-省内件',
          bulkpen: '672E E071-00 18',
          endName: '南山招商部',
        }),
      },
    });
    expect(meta.bulkpen).toBe('672E E071-00 18');
    expect(meta.pkgName).toBe('深圳-同城-省内件');
    expect(meta.destName).toBe('南山招商部');

    const xml = buildKuaiMaiPickupLabelXml({
      orderId: 'ADHOC-TEST',
      carrierName: '韵达快递 (Yunda Express)',
      trackingNumber: '313149891659073',
      bulkpen: meta.bulkpen,
      destName: meta.destName,
      pkgName: meta.pkgName,
      recipientName: '张三',
      recipientMobile: '13800138000',
      recipientAddress: '广东省深圳市南山区招商街道示例路1号',
      senderName: '发件人',
      senderMobile: '13900139000',
      senderAddress: '广东省深圳市光明区示例路2号',
      cargo: '芯片',
      remark: null,
      payMode: 'online',
    });
    expect(xml).toContain("<render width='76' height='130'>");
    expect(xml).toContain("xEnd='592' yEnd='1024' thickness='3'");
    expect(xml).toContain("font='TSS24.BF2' xMultiple='2' yMultiple='3' bold='1'>672E E071-00 18</t>");
    expect(xml).toContain('集包地: 深圳-同城-省内件');
    expect(xml).toContain("codeType='128' height='112' style='2'");
    expect(xml).toContain('>韵达快递</t>');
    expect(xml).toContain('138****8000');
    expect(xml).toContain('139****9000');
    expect(xml).not.toContain('13800138000');
    expect(xml).toContain("<qrc x='452' y='884'");
  });

  it('dispatches via KuaiMai tsplTemplatePrint when kuaimaiTemplateId is configured', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1', role: 'ADMIN' });
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: {
        kuaimaiEnabled: true,
        kuaimaiAppId: 'km-app-1',
        kuaimaiAppSecret: 'km-sec-1',
        kuaimaiDeviceSn: 'KME31G-SN-01',
        kuaimaiTemplateId: '1634998572',
        kuaimaiTemplateTableName: 'express_bill',
      },
    });
    const kmCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      kmCalls.push({ url, body });
      return new Response(JSON.stringify({ status: true, data: { jobIds: ['KM-TPL-1'] } }), { status: 200 });
    }));

    const res = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/providers/kuaimai/print-pickup-label', {
      method: 'POST',
      body: JSON.stringify({
        pickupLabel: {
          orderId: 'ADHOC-TPL-1',
          carrierName: '韵达快递 (Yunda Express)',
          trackingNumber: '313149891659073',
          bulkpen: '672E E071-00 18',
          pkgName: '深圳-同城-省内件',
          recipientName: '张三',
          recipientMobile: '13800138000',
          recipientAddress: '广东省深圳市南山区示例路1号',
          senderName: '发件人',
          senderMobile: '13900139000',
          senderAddress: '广东省深圳市光明区示例路2号',
          cargo: '芯片',
          payMode: 'online',
        },
      }),
    }), {} as never);
    expect(res?.status).toBe(200);
    await expect(res?.json()).resolves.toMatchObject({
      success: true,
      data: { sn: 'KME31G-SN-01', trackingNumber: '313149891659073', kuaimaiJobIds: ['KM-TPL-1'] },
    });
    expect(kmCalls).toHaveLength(1);
    expect(kmCalls[0].url).toBe('https://cloud.kuaimai.com/api/cloud/print/tsplTemplatePrint');
    expect(kmCalls[0].body.templateId).toBe(1634998572);
    const parsedRender = JSON.parse(String(kmCalls[0].body.renderDataArray)) as Array<Record<string, Array<Record<string, string>>>>;
    expect(parsedRender[0].express_bill[0]).toMatchObject({
      carrierName: '韵达快递',
      trackingNumber: '313149891659073',
      bulkpen: '672E E071-00 18',
      pkgName: '深圳-同城-省内件',
      payMode: '在线支付',
    });
  });

  it('requests official Kuaidi100 returnType=20 waybill image for Yunda and prints official image to E31G', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1', role: 'ADMIN' });
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: {
        kuaidi100Enabled: true,
        kuaidi100Key: 'kd-key-1',
        kuaidi100Secret: 'kd-sec-1',
        kuaidi100SenderName: 'SMITH',
        kuaidi100SenderMobile: '18987401636',
        kuaidi100SenderAddress: '广东省深圳市光明区示例路1号',
        kuaimaiEnabled: true,
        kuaimaiAppId: 'km-app-1',
        kuaimaiAppSecret: 'km-sec-1',
        kuaimaiDeviceSn: 'KME31G-SN-01',
      },
    });

    let borderParam: Record<string, unknown> = {};
    let kmXml = '';
    const fakePng = new Uint8Array(64).fill(0x89);
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('borderapi.do')) {
        const form = new URLSearchParams(String(init?.body ?? ''));
        borderParam = JSON.parse(form.get('param') ?? '{}') as Record<string, unknown>;
        return new Response(JSON.stringify({
          result: true,
          returnCode: '200',
          data: {
            taskId: 'TASK-YD-OFFICIAL',
            kuaidinum: '313149891659999',
            label: 'https://api.kuaidi100.com/label/yunda-official.png',
            eorder: JSON.stringify({ bulkpen: '672E E071-00 18', pkgName: '深圳-同城-省内件' }),
          },
        }), { status: 200 });
      }
      if (url === 'https://api.kuaidi100.com/label/yunda-official.png') {
        return new Response(fakePng, { status: 200, headers: { 'content-type': 'image/png' } });
      }
      if (url.includes('cloud.kuaimai.com/api/cloud/print/tsplXmlWrite')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        kmXml = String(body.xmlStr ?? '');
        return new Response(JSON.stringify({ status: true, data: { jobIds: ['KM-OFFICIAL-IMG-1'] } }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    const db = {
      prepare: vi.fn(() => ({
        bind: () => ({
          first: async () => null,
          run: async () => ({ meta: { changes: 1 } }),
        }),
      })),
    };

    const res = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/pickup-print', {
      method: 'POST',
      body: JSON.stringify({
        platform: 'kuaidi100',
        carrierCode: 'yunda',
        printMode: 'kuaimai',
        recMan: { name: '舒素', mobile: '15013707538', printAddr: '深圳市南山区招商街道文竹园23栋501' },
      }),
    }), { DB: db } as never);
    expect(res?.status).toBe(200);
    await expect(res?.json()).resolves.toMatchObject({
      success: true,
      data: {
        carrierCode: 'yunda',
        trackingNumber: '313149891659999',
        officialImageUsed: true,
        labelUrl: 'https://api.kuaidi100.com/label/yunda-official.png',
        kuaimaiDispatched: true,
        kuaimaiJobIds: ['KM-OFFICIAL-IMG-1'],
      },
    });
    expect(borderParam.returnType).toBe('20');
    expect(borderParam.tempid).toBe('60d48922c7cbaa001441d3ab');
    expect(String(borderParam.callBackUrl)).toContain('/admin/webhooks/kuaidi100-border?ref=');
    expect(kmXml).toContain("<img x='0' y='0'>");
  });

  it('tracks live logistics trajectory and cancels Kuaidi100 pickup order', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1', role: 'ADMIN' });
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: {
        kuaidi100Enabled: true,
        kuaidi100Key: 'kd-key-1',
        kuaidi100Secret: 'kd-sec-1',
        kuaidi100Customer: 'kd-cust-1',
      },
    });

    const storedRow = {
      id: 'ship-row-1',
      provider_key: 'kuaidi100',
      merchant_reference: 'ADHOC-TEST1',
      order_id: 'ADHOC-TEST1',
      state: 'COMPLETED',
      external_order_id: 'TASK-YD-1',
      tracking_number: '313149891659073',
      response_json: JSON.stringify({
        data: { orderId: '464298108', taskId: 'TASK-YD-1', kuaidinum: '313149891659073' },
        _meta: { carrierCode: 'yunda', carrierName: '韵达快递', recMobile: '15013707538' },
      }),
    };
    const db = {
      prepare: vi.fn(() => ({
        bind: () => ({
          first: async () => storedRow,
          run: async () => ({ meta: { changes: 1 } }),
        }),
      })),
    };

    let cancelParam: Record<string, unknown> = {};
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/poll/query.do')) {
        return new Response(JSON.stringify({
          message: 'ok',
          status: '200',
          state: '0',
          data: [
            { ftime: '2026-12-20 12:30:00', context: '【深圳市】快件已到达 深圳南山分拨中心' },
            { ftime: '2026-12-20 09:10:00', context: '【深圳市】韵达快递员已揽收' },
          ],
        }), { status: 200 });
      }
      if (url.includes('borderapi.do')) {
        const form = new URLSearchParams(String(init?.body ?? ''));
        cancelParam = JSON.parse(form.get('param') ?? '{}') as Record<string, unknown>;
        return new Response(JSON.stringify({ result: true, returnCode: '200', message: '取消成功' }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    const trackRes = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/shipments/ship-row-1/track', {
      method: 'POST',
      body: '{}',
    }), { DB: db } as never);
    expect(trackRes?.status).toBe(200);
    await expect(trackRes?.json()).resolves.toMatchObject({
      success: true,
      data: {
        logisticsStage: 'IN_TRANSIT',
        logisticsStageLabel: '运输中',
        latestEventText: '【深圳市】快件已到达 深圳南山分拨中心',
      },
    });

    const cancelRes = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/shipments/ship-row-1/cancel', {
      method: 'POST',
      body: JSON.stringify({ cancelMsg: '客户取消' }),
    }), { DB: db } as never);
    expect(cancelRes?.status).toBe(200);
    await expect(cancelRes?.json()).resolves.toMatchObject({
      success: true,
      data: {
        state: 'CANCELLED',
        logisticsStage: 'CANCELLED',
        logisticsStageLabel: '已撤销',
      },
    });
    expect(cancelParam).toMatchObject({ taskId: 'TASK-YD-1', orderId: '464298108', cancelMsg: '客户取消' });
  });

  it('defers KuaiMai print when Kuaidi100 returnType=20 label arrives async via webhook (prints once, never twice)', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1', role: 'ADMIN' });
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: {
        kuaidi100Enabled: true,
        kuaidi100Key: 'kd-key-1',
        kuaidi100Secret: 'kd-sec-1',
        kuaidi100SenderName: 'SMITH',
        kuaidi100SenderMobile: '18987401636',
        kuaidi100SenderAddress: '广东省深圳市光明区测试仓',
        kuaimaiEnabled: true,
        kuaimaiAppId: 'km-app',
        kuaimaiAppSecret: 'km-sec',
        kuaimaiDeviceSn: 'KME31G25220050',
      },
    });

    let kuaimaiPrintCount = 0;
    let capturedCallbackUrl = '';
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('borderapi.do')) {
        const form = new URLSearchParams(String(init?.body ?? ''));
        const param = JSON.parse(form.get('param') ?? '{}') as Record<string, unknown>;
        capturedCallbackUrl = String(param.callBackUrl ?? '');
        return new Response(JSON.stringify({
          result: true,
          returnCode: '200',
          data: { taskId: 'TASK-ASYNC-1', orderId: 'ORD-ASYNC-1', kuaidinum: '313150199999999' },
        }), { status: 200 });
      }
      if (url.includes('getImage/yunda-async')) {
        return new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        });
      }
      if (url.includes('tsplXmlWrite')) {
        kuaimaiPrintCount += 1;
        return new Response(JSON.stringify({ status: true, data: { jobIds: [`KM-${kuaimaiPrintCount}`] } }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }));

    let storedRow: { id: string; request_hash: string; state: string; tracking_number: string | null; response_json: string | null } | null = null;
    const db = {
      prepare: vi.fn((sql: string) => ({
        bind: (...args: unknown[]) => ({
          first: async () => storedRow,
          run: async () => {
            if (sql.includes('INSERT OR IGNORE INTO native_shipping_provider_orders')) {
              storedRow = { id: 'row-async-1', request_hash: String(args[5]), state: 'PROCESSING', tracking_number: null, response_json: null };
            } else if (sql.includes("UPDATE native_shipping_provider_orders SET state = 'COMPLETED'")) {
              storedRow = { ...storedRow!, state: 'COMPLETED', tracking_number: String(args[1]), response_json: String(args[2]) };
            } else if (sql.includes('SET tracking_number = COALESCE')) {
              storedRow = { ...storedRow!, response_json: String(args[1]) };
            }
            return { meta: { changes: 1 } };
          },
        }),
      })),
    };

    const res = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/pickup-print', {
      method: 'POST',
      body: JSON.stringify({
        reference: 'ADHOC-ASYNC1',
        carrierCode: 'yunda',
        printMode: 'kuaimai',
        recMan: { name: '张三', mobile: '13800138000', printAddr: '上海市浦东新区张江路1号' },
      }),
    }), { DB: db } as never);
    expect(res?.status).toBe(200);
    await expect(res?.json()).resolves.toMatchObject({
      success: true,
      data: { awaitingOfficialLabel: true, kuaimaiDispatched: true },
    });
    // Must NOT have printed a fallback XML copy before the webhook arrives.
    expect(kuaimaiPrintCount).toBe(0);

    // Webhook delivers the official waybill image ~3s later -> prints ONCE.
    const cbRes = await tryNativeShipping(new Request(capturedCallbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kuaidinum: '313150199999999',
        label: 'http://api.kuaidi100.com/label/getImage/yunda-async.png',
      }),
    }), { DB: db } as never);
    expect(cbRes?.status).toBe(200);
    expect(kuaimaiPrintCount).toBe(1);

    // Duplicate webhook callback must NOT trigger a second print.
    await tryNativeShipping(new Request(capturedCallbackUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        kuaidinum: '313150199999999',
        label: 'http://api.kuaidi100.com/label/getImage/yunda-async.png',
      }),
    }), { DB: db } as never);
    expect(kuaimaiPrintCount).toBe(1);
  });

  it('automatically syncs stale active domestic shipments in background cron', async () => {
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: {
        kuaidi100Enabled: true,
        kuaidi100Key: 'kd-key-1',
        kuaidi100Secret: 'kd-sec-1',
        kuaidi100Customer: 'kd-cust-1',
      },
    });

    const staleRow = {
      id: 'cron-row-1',
      provider_key: 'kuaidi100',
      merchant_reference: 'ADHOC-CRON1',
      order_id: 'ADHOC-CRON1',
      state: 'COMPLETED',
      external_order_id: 'TASK-CRON-1',
      tracking_number: '313150156120925',
      created_at: new Date(Date.now() - 60 * 60_000).toISOString(),
      response_json: JSON.stringify({
        data: { kuaidinum: '313150156120925' },
        _meta: { carrierCode: 'yunda', recMobile: '18777024040', trackingStage: 'AWAITING_PICKUP' },
      }),
    };
    let savedJson = '';
    const db = {
      prepare: vi.fn((sql: string) => ({
        bind: (...args: unknown[]) => ({
          all: async () => ({ results: [staleRow] }),
          first: async () => null,
          run: async () => {
            if (sql.includes('UPDATE native_shipping_provider_orders SET response_json')) {
              savedJson = String(args[0]);
            }
            return { meta: { changes: 1 } };
          },
        }),
      })),
    };

    vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
      if (String(input).includes('/poll/query.do')) {
        return new Response(JSON.stringify({
          message: 'ok',
          status: '200',
          state: '1',
          data: [{ ftime: '2026-12-20 18:30:03', context: '【深圳市】韵达快递已揽收' }],
        }), { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${String(input)}`);
    }));

    const summary = await processNativeDomesticShipmentTracking({ DB: db } as never);
    expect(summary).toEqual({ checked: 1, updated: 1, failed: 0 });
    expect(JSON.parse(savedJson)._meta).toMatchObject({
      trackingStage: 'PICKED_UP',
      latestEventText: '【深圳市】韵达快递已揽收',
    });
  });

  it('reverts mall order status from SHIPPED back to pre-ship status when its only shipment is cancelled', async () => {
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1', role: 'ADMIN' });
    getNativePluginConfig.mockResolvedValue({
      enabled: true,
      config: { kuaidi100Enabled: true, kuaidi100Key: 'kd-key-1', kuaidi100Secret: 'kd-sec-1' },
    });

    const providerRow = {
      id: 'ship-ord-cancel-1',
      provider_key: 'kuaidi100',
      merchant_reference: 'bo_ord_test_1',
      order_id: 'ord_test_1',
      state: 'COMPLETED',
      external_order_id: 'TASK-ORD-1',
      tracking_number: '313150213790813',
      response_json: JSON.stringify({
        data: { orderId: '464999999', taskId: 'TASK-ORD-1', kuaidinum: '313150213790813' },
        _meta: { carrierCode: 'yunda' },
      }),
    };
    let updatedOrderStatus = 'SHIPPED';
    let updatedOrderPayload = '';
    const db = {
      batch: vi.fn(async (stmts: Array<{ sql: string; args: unknown[] }>) => {
        for (const s of stmts) {
          if (s.sql.includes('UPDATE native_order_snapshots')) {
            updatedOrderStatus = String(s.args[0]);
            updatedOrderPayload = String(s.args[1]);
          }
        }
        return stmts.map(() => ({ success: true, meta: { changes: 1 } }));
      }),
      prepare: vi.fn((sql: string) => ({
        bind: (...args: unknown[]) => ({
          sql,
          args,
          first: async () => {
            if (sql.includes('FROM native_shipping_provider_orders')) return providerRow;
            if (sql.includes('COUNT(*) AS cnt FROM native_shipments')) return { cnt: 0 };
            if (sql.includes('FROM native_order_snapshots')) {
              return { status: 'SHIPPED', payload: JSON.stringify({ id: 'ord_test_1', status: 'SHIPPED', paymentStatus: 'PENDING' }) };
            }
            if (sql.includes('FROM native_order_audit')) return { from_status: 'PENDING' };
            return null;
          },
          run: async () => ({ meta: { changes: 1 } }),
        }),
      })),
    };

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ result: true, returnCode: '200', message: '取消成功' }), { status: 200 })));

    const res = await tryNativeShipping(new Request('https://api.example/api/v1/extensions/plugin/shipping/api/admin/shipments/ship-ord-cancel-1/cancel', {
      method: 'POST',
      body: JSON.stringify({ cancelMsg: '测试撤单' }),
    }), { DB: db } as never);
    expect(res?.status).toBe(200);
    await expect(res?.json()).resolves.toMatchObject({
      success: true,
      data: {
        state: 'CANCELLED',
        logisticsStage: 'CANCELLED',
        orderReverted: true,
        orderStatus: 'PENDING',
      },
    });
    expect(updatedOrderStatus).toBe('PENDING');
    expect(JSON.parse(updatedOrderPayload).status).toBe('PENDING');
  });
});
