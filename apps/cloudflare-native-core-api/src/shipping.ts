import { authenticateNativeAdmin, authenticateNativeUser, type NativeAuthEnv } from './auth';
import { getNativePluginConfig, type PluginSettingsEnv } from './plugin-settings';
import {
  buildKuaiMaiPickupLabelXml, buildKuaiMaiTemplateRenderData, constantTimeTextEqual, extractKuaidi100BorderOrderMeta,
  extractKuaidi100LabelMedia, fetchOfficialWaybillImageBase64, FourPxNativeProvider, Kuaidi100NativeProvider, KuaiMaiNativeProvider,
  parseChinaAddressParts, type PickupLabelData, sha256Hex, ShippingProviderError, signKuaidi100Webhook,
  YUNYANG_CARRIER_TO_SUBTAG, YUNYANG_TAG_TO_CARRIER, YunyangNativeProvider,
} from './shipping-providers';
import {
  defaultKuaidi100TempIdFor, detectCarriers, getCarrier, kuaidi100CodeFor, matchCarrierByName,
  SHIPPING_CARRIERS, trackingUrlFor,
} from './shipping-carriers';
import { shipmentStatuses, upsertSupplierShipment } from './shipments';

interface NativeShippingEnv extends NativeAuthEnv, PluginSettingsEnv {
  DB: D1Database;
}

interface ShippingItem {
  productKind?: unknown;
}

interface ShippingRequest {
  items?: unknown;
}

type JsonObject = Record<string, unknown>;

interface ProviderOrderRow {
  operation?: string;
  merchant_reference?: string;
  order_id?: string;
  request_hash: string;
  state: 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'UNKNOWN' | 'CANCELLED';
  response_json: string | null;
}

const manualMethod = {
  methodId: 'standard',
  methodName: 'Standard Shipping',
  description: 'Built-in manual shipping rate',
  rate: 0,
  currency: 'USD',
  estimatedDays: null,
  isFree: true,
  pluginSlug: 'shipping',
};

function success(data: unknown): Response {
  return Response.json({ success: true, data }, {
    headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-shipping' },
  });
}

function failure(status: number, code: string, message: string): Response {
  return Response.json({ success: false, error: { code, message } }, {
    status,
    headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-shipping' },
  });
}

function providerFailure(error: unknown): Response {
  const provider = error instanceof ShippingProviderError ? error : null;
  const code = provider?.code ?? 'PROVIDER_ERROR';
  const status = code === 'IDEMPOTENCY_CONFLICT' || code === 'PROVIDER_REQUEST_PENDING'
    ? 409 : provider?.retryable ? 503 : 400;
  return Response.json({ success: false, error: { code, message: error instanceof Error ? error.message : 'Shipping provider request failed', retryable: provider?.retryable ?? false } }, {
    status, headers: { 'cache-control': 'no-store', 'x-jiffoo-runtime': 'cloudflare-native-d1-shipping-1.1.0' },
  });
}

function object(value: unknown): JsonObject {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}

function string(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function providerConfig(env: NativeShippingEnv): Promise<JsonObject> {
  const stored = await getNativePluginConfig(env, 'shipping');
  if (!stored?.enabled) throw new ShippingProviderError('Shipping plugin is disabled', 'PLUGIN_DISABLED');
  return stored.config;
}

async function kuaidi100(env: NativeShippingEnv): Promise<Kuaidi100NativeProvider> {
  const config = await providerConfig(env);
  const settings = kuaidi100Settings(config);
  if (!settings.enabled || !settings.key || !settings.secret) throw new ShippingProviderError('Kuaidi100 is not configured', 'PROVIDER_NOT_CONFIGURED');
  return new Kuaidi100NativeProvider({
    key: settings.key,
    secret: settings.secret,
    customer: settings.customer ?? undefined,
    environment: settings.environment,
    ...(settings.apiBaseUrl ? { apiBaseUrl: settings.apiBaseUrl } : {}),
    ...(settings.pollBaseUrl ? { pollBaseUrl: settings.pollBaseUrl } : {}),
  });
}

async function kuaimai(env: NativeShippingEnv): Promise<KuaiMaiNativeProvider> {
  const config = await providerConfig(env);
  const settings = kuaidi100Settings(config);
  if (!settings.kuaimaiAppId || !settings.kuaimaiAppSecret) {
    throw new ShippingProviderError('KuaiMai cloud printer appId and appSecret are not configured', 'PROVIDER_NOT_CONFIGURED');
  }
  return new KuaiMaiNativeProvider({
    appId: settings.kuaimaiAppId,
    appSecret: settings.kuaimaiAppSecret,
    ...(settings.kuaimaiApiBaseUrl ? { apiBaseUrl: settings.kuaimaiApiBaseUrl } : {}),
  });
}

export async function borderCallbackToken(secret: string, ref: string): Promise<string> {
  return (await sha256Hex(`kuaidi100-border:${secret}:${ref}`)).slice(0, 32);
}

async function buildBorderCallbackUrl(
  origin: string,
  settings: Kuaidi100RuntimeSettings,
  ref: string,
  fallbackUrl: string,
): Promise<string> {
  if (settings.secret) {
    const sig = await borderCallbackToken(settings.secret, ref);
    return `${origin}/api/v1/extensions/plugin/shipping/api/admin/webhooks/kuaidi100-border?ref=${encodeURIComponent(ref)}&sig=${sig}`;
  }
  return fallbackUrl;
}

function isTemplateRejectionError(error: unknown): boolean {
  if (!(error instanceof ShippingProviderError)) return false;
  return /tempid|tempId|returnType|模板|短链|不支持.*打印/i.test(error.message);
}

function isBorderServiceOrRouteError(error: unknown): boolean {
  if (!(error instanceof ShippingProviderError)) return false;
  return /当前线路不可达|不支持.*业务类型|serviceType/i.test(error.message);
}

async function createBorderPickupSingle(
  provider: Kuaidi100NativeProvider,
  input: JsonObject,
): Promise<JsonObject> {
  try {
    return await provider.createPickup(input);
  } catch (error) {
    if ((input.returnType || input.tempid) && isTemplateRejectionError(error)) {
      const fallbackInput: JsonObject = { ...input };
      delete fallbackInput.returnType;
      delete fallbackInput.tempid;
      return await provider.createPickup(fallbackInput);
    }
    throw error;
  }
}

async function createBorderPickupResilient(
  provider: Kuaidi100NativeProvider,
  borderInput: JsonObject,
): Promise<JsonObject> {
  try {
    return await createBorderPickupSingle(provider, borderInput);
  } catch (error) {
    if (!isBorderServiceOrRouteError(error)) throw error;
    const kuaidicom = string(borderInput.kuaidicom)?.toLowerCase() ?? '';
    const currentSvc = string(borderInput.serviceType);
    const fallbackServices: Array<string | null> = kuaidicom === 'jd'
      ? ['标准快递', '特快送', null].filter((svc) => svc !== currentSvc)
      : (currentSvc ? [null] : []);
    let lastError: unknown = error;
    for (const nextSvc of fallbackServices) {
      const altInput: JsonObject = { ...borderInput };
      if (nextSvc === null) {
        delete altInput.serviceType;
      } else {
        altInput.serviceType = nextSvc;
      }
      try {
        return await createBorderPickupSingle(provider, altInput);
      } catch (retryErr) {
        lastError = retryErr;
        if (!isBorderServiceOrRouteError(retryErr)) throw retryErr;
      }
    }
    throw lastError;
  }
}

async function dispatchKuaiMaiPickupLabel(
  env: NativeShippingEnv,
  sn: string,
  pickupLabel: PickupLabelData,
  settings: Kuaidi100RuntimeSettings,
  templateIdOverride?: string | null,
): Promise<{ response: JsonObject; officialImageUsed: boolean }> {
  const provider = await kuaimai(env);
  const officialImages: string[] = Array.isArray(pickupLabel.labelImages)
    ? pickupLabel.labelImages.filter((v) => typeof v === 'string' && v.trim().length >= 16)
    : [];
  if (officialImages.length === 0 && pickupLabel.labelUrl) {
    const downloaded = await fetchOfficialWaybillImageBase64(pickupLabel.labelUrl);
    if (downloaded) officialImages.push(downloaded);
  }
  if (officialImages.length > 0) {
    const response = await provider.printLabelImages({
      sn,
      imagesBase64: officialImages,
      widthMm: settings.kuaimaiLabelWidthMm,
      heightMm: settings.kuaimaiLabelHeightMm,
      printTimes: 1,
    });
    return { response, officialImageUsed: true };
  }
  const templateId = (templateIdOverride ?? settings.kuaimaiTemplateId)?.trim();
  if (templateId) {
    const renderDataArray = buildKuaiMaiTemplateRenderData(pickupLabel, settings.kuaimaiTemplateTableName);
    const response = await provider.printTsplTemplate({ sn, templateId, renderDataArray, printTimes: 1 });
    return { response, officialImageUsed: false };
  }
  const xmlStr = buildKuaiMaiPickupLabelXml(pickupLabel, {
    widthMm: settings.kuaimaiLabelWidthMm,
    heightMm: settings.kuaimaiLabelHeightMm,
  });
  const response = await provider.printTsplXml({ sn, xmlStr, printTimes: 1 });
  return { response, officialImageUsed: false };
}

async function fourpx(env: NativeShippingEnv): Promise<FourPxNativeProvider> {
  const config = await providerConfig(env);
  const appKey = string(config.fourpxAppKey);
  const appSecret = string(config.fourpxAppSecret);
  if (config.fourpxEnabled !== true || !appKey || !appSecret) throw new ShippingProviderError('4PX is not configured', 'PROVIDER_NOT_CONFIGURED');
  return new FourPxNativeProvider({
    appKey, appSecret, environment: config.mode === 'test' ? 'test' : 'live',
    accessToken: string(config.fourpxAccessToken) ?? undefined,
    language: config.fourpxLanguage === 'cn' ? 'cn' : 'en',
  });
}

export async function yunyang(env: NativeShippingEnv): Promise<YunyangNativeProvider> {
  const config = await providerConfig(env);
  const appId = string(config.yunyangAppId);
  const appKey = string(config.yunyangAppKey);
  if (config.yunyangEnabled !== true || !appId || !appKey) {
    throw new ShippingProviderError('Yunyang is not configured', 'PROVIDER_NOT_CONFIGURED');
  }
  const apiBaseUrl = string(config.yunyangApiBaseUrl);
  return new YunyangNativeProvider({
    appId,
    appKey,
    ...(apiBaseUrl ? { apiBaseUrl } : {}),
  });
}

export function isYunyangReady(config: JsonObject): boolean {
  return config.yunyangEnabled === true && Boolean(string(config.yunyangAppId)) && Boolean(string(config.yunyangAppKey));
}

function json(value: string | null): unknown {
  if (!value) return null;
  try { return JSON.parse(value); } catch { return null; }
}

function extractProviderIdentity(response: unknown): { externalOrderId: string | null; trackingNumber: string | null } {
  const root = object(response);
  const data = object(root.data);
  const result = object(root.result);
  const first = (keys: string[]) => keys.map((key) => string(data[key]) ?? string(result[key]) ?? string(root[key])).find(Boolean) ?? null;
  return {
    externalOrderId: first(['taskId', 'orderId', 'shopbill', 'request_no', '4px_tracking_no']),
    trackingNumber: first(['kuaidinum', 'waybill', '4px_tracking_no', 'label_barcode']),
  };
}

async function providerCreate(
  env: NativeShippingEnv, provider: 'kuaidi100' | 'fourpx' | 'yunyang', reference: string,
  operation: string, orderId: string, payload: JsonObject, invoke: () => Promise<JsonObject>,
): Promise<{ replayed: boolean; response: unknown }> {
  const requestHash = await sha256Hex(JSON.stringify(payload));
  let existing = await env.DB.prepare(
    'SELECT request_hash, state, response_json, error_code FROM native_shipping_provider_orders WHERE provider_key = ?1 AND operation = ?2 AND merchant_reference = ?3',
  ).bind(provider, operation, reference).first<ProviderOrderRow & { error_code?: string | null }>();
  if (existing) {
    const canReclaim = existing.state === 'FAILED'
      || existing.state === 'CANCELLED'
      || (existing.state === 'UNKNOWN' && Boolean(existing.error_code) && existing.error_code !== 'TIMEOUT' && existing.error_code !== 'NETWORK_ERROR');
    if (existing.state === 'COMPLETED') {
      if (existing.request_hash !== requestHash) throw new ShippingProviderError('The provider reference was already used with a different payload', 'IDEMPOTENCY_CONFLICT');
      return { replayed: true, response: json(existing.response_json) };
    }
    if (!canReclaim) {
      if (existing.request_hash !== requestHash) throw new ShippingProviderError('The provider reference was already used with a different payload', 'IDEMPOTENCY_CONFLICT');
      throw new ShippingProviderError('The provider request is processing or needs reconciliation', 'PROVIDER_REQUEST_PENDING', true);
    }
    const reclaimed = await env.DB.prepare(
      "UPDATE native_shipping_provider_orders SET request_hash = ?1, state = 'PROCESSING', error_code = NULL, error_message = NULL, updated_at = ?2 WHERE provider_key = ?3 AND operation = ?4 AND merchant_reference = ?5 AND state IN ('FAILED', 'CANCELLED', 'UNKNOWN')",
    ).bind(requestHash, new Date().toISOString(), provider, operation, reference).run();
    if ((reclaimed.meta.changes ?? 0) !== 1) throw new ShippingProviderError('The provider request is already processing', 'PROVIDER_REQUEST_PENDING', true);
  } else {
    const now = new Date().toISOString();
    const claimed = await env.DB.prepare(
      `INSERT OR IGNORE INTO native_shipping_provider_orders
       (id, provider_key, merchant_reference, order_id, operation, request_hash, state, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'PROCESSING', ?7, ?7)`,
    ).bind(crypto.randomUUID(), provider, reference, orderId, operation, requestHash, now).run();
    if ((claimed.meta.changes ?? 0) !== 1) {
      existing = await env.DB.prepare(
        'SELECT request_hash, state, response_json FROM native_shipping_provider_orders WHERE provider_key = ?1 AND operation = ?2 AND merchant_reference = ?3',
      ).bind(provider, operation, reference).first<ProviderOrderRow>();
      if (!existing) {
        throw new ShippingProviderError(`Unable to record shipping order for provider "${provider}" (ensure D1 migration 0097 is applied)`, 'PROVIDER_CLAIM_FAILED');
      }
      if (existing.request_hash !== requestHash) throw new ShippingProviderError('The provider reference was already used with a different payload', 'IDEMPOTENCY_CONFLICT');
      if (existing.state === 'COMPLETED') return { replayed: true, response: json(existing.response_json) };
      throw new ShippingProviderError('The provider request is already processing', 'PROVIDER_REQUEST_PENDING', true);
    }
  }

  let response: JsonObject;
  try {
    response = await invoke();
  } catch (error) {
    const normalized = error instanceof ShippingProviderError ? error : new ShippingProviderError('Shipping provider request failed', 'PROVIDER_ERROR');
    await env.DB.prepare(
      `UPDATE native_shipping_provider_orders SET state = ?1, error_code = ?2, error_message = ?3, updated_at = ?4
       WHERE provider_key = ?5 AND operation = ?6 AND merchant_reference = ?7`,
    ).bind(normalized.outcomeUnknown ? 'UNKNOWN' : 'FAILED', normalized.code, normalized.message, new Date().toISOString(), provider, operation, reference).run();
    throw normalized;
  }

  const identity = extractProviderIdentity(response);
  try {
    const persisted = await env.DB.prepare(
      `UPDATE native_shipping_provider_orders SET state = 'COMPLETED', external_order_id = ?1,
       tracking_number = ?2, response_json = ?3, updated_at = ?4
       WHERE provider_key = ?5 AND operation = ?6 AND merchant_reference = ?7 AND state = 'PROCESSING'`,
    ).bind(identity.externalOrderId, identity.trackingNumber, JSON.stringify(response), new Date().toISOString(), provider, operation, reference).run();
    if ((persisted.meta.changes ?? 0) !== 1) throw new Error('Provider result update did not match its claim');
    return { replayed: false, response };
  } catch {
    await env.DB.prepare(
      `UPDATE native_shipping_provider_orders SET state = 'UNKNOWN', error_code = 'RESULT_PERSISTENCE_ERROR',
       error_message = 'The provider accepted the request but its result could not be persisted', updated_at = ?1
       WHERE provider_key = ?2 AND operation = ?3 AND merchant_reference = ?4 AND state = 'PROCESSING'`,
    ).bind(new Date().toISOString(), provider, operation, reference).run().catch(() => undefined);
    throw new ShippingProviderError('The provider accepted the request but its result requires reconciliation', 'RESULT_PERSISTENCE_ERROR', true, true);
  }
}

function callbackStatus(event: JsonObject, lastResult: JsonObject): string {
  const status = string(event.status)?.toLowerCase();
  const state = String(lastResult.state ?? '');
  if (lastResult.ischeck === '1' || state === '3' || status === 'shutdown') return 'DELIVERED';
  if (status === 'abort') return 'EXCEPTION';
  if (state === '5') return 'OUT_FOR_DELIVERY';
  return 'IN_TRANSIT';
}

function callbackEvents(lastResult: JsonObject, overallStatus: string): Array<Record<string, unknown>> {
  if (!Array.isArray(lastResult.data)) return [];
  return lastResult.data.map((entry) => {
    const item = object(entry);
    return {
      status: /^[A-Z_]+$/.test(string(item.status)?.toUpperCase() ?? '') ? string(item.status) : overallStatus,
      occurredAt: string(item.ftime) ?? string(item.time) ?? new Date().toISOString(),
      description: string(item.context),
    };
  });
}

function providerPath(pathname: string): string | null {
  for (const prefix of ['/api/v1/extensions/plugin/shipping/api', '/api/v1/plugins/shipping', '/api/v1/shipping']) {
    if (pathname.startsWith(prefix)) return pathname.slice(prefix.length) || '/';
  }
  return null;
}

async function adminProviderRequest(request: Request, env: NativeShippingEnv, path: string): Promise<Response> {
  const administrator = await authenticateNativeAdmin(request, env);
  if (!administrator) return failure(401, 'UNAUTHORIZED', 'Administrator authentication is required');
  const body = object(await request.json<unknown>().catch(() => null));
  try {
    const requireOrder = async (): Promise<string | Response> => {
      const orderId = string(body.orderId);
      if (!orderId) return failure(400, 'ORDER_ID_REQUIRED', 'orderId is required for create operations');
      const order = await env.DB.prepare('SELECT id FROM native_order_snapshots WHERE id = ?1').bind(orderId).first();
      return order ? orderId : failure(404, 'ORDER_NOT_FOUND', 'The Bokmoo order does not exist');
    };
    if (path === '/admin/providers/kuaidi100/label-orders') {
      const reference = string(body.reference);
      const orderId = await requireOrder();
      if (orderId instanceof Response) return orderId;
      const input = object(body.input);
      if (!reference) return failure(400, 'REFERENCE_REQUIRED', 'reference is required');
      if (!string(input.partnerId)) return failure(400, 'PARTNER_ID_REQUIRED', 'input.partnerId is required');
      if (['CLOUD', 'ORDERFIRST'].includes(string(input.printType)?.toUpperCase() ?? '') && !string(input.siid)) return failure(400, 'SIID_REQUIRED', 'input.siid is required for cloud printing');
      return success(await providerCreate(env, 'kuaidi100', reference, 'label.order', orderId, input, async () => (await kuaidi100(env)).createLabel(input)));
    }
    if (path === '/admin/providers/kuaidi100/reprint') {
      const input = object(body.input ?? body);
      const taskId = string(input.taskId);
      if (!taskId) return failure(400, 'TASK_ID_REQUIRED', 'taskId is required');
      const config = await providerConfig(env);
      const siid = string(input.siid) ?? string(config.kuaidi100PrinterSiid);
      return success(await (await kuaidi100(env)).reprintLabel({ taskId, ...(siid ? { siid } : {}) }));
    }
    if (path === '/admin/providers/kuaidi100/label-orders/cancel') {
      const input = object(body.input ?? body);
      const config = await providerConfig(env);
      const settings = kuaidi100Settings(config);
      const carrierRaw = string(input.kuaidicom) ?? string(input.carrierCode) ?? settings.defaultCarrier;
      const kuaidicom = carrierRaw ? (kuaidi100CodeFor(carrierRaw) ?? carrierRaw) : null;
      const kuaidinum = string(input.kuaidinum) ?? string(input.trackingNumber);
      if (!kuaidicom || !kuaidinum) return failure(400, 'VALIDATION_ERROR', 'kuaidicom and kuaidinum are required');
      const payload: JsonObject = {
        kuaidicom,
        kuaidinum,
        ...(string(input.partnerId) ?? settings.partnerId ? { partnerId: string(input.partnerId) ?? settings.partnerId } : {}),
        ...(string(input.partnerKey) ?? settings.partnerKey ? { partnerKey: string(input.partnerKey) ?? settings.partnerKey } : {}),
        ...(string(input.partnerSecret) ?? settings.partnerSecret ? { partnerSecret: string(input.partnerSecret) ?? settings.partnerSecret } : {}),
        ...(string(input.net) ?? settings.net ? { net: string(input.net) ?? settings.net } : {}),
        ...(string(input.reason) ? { reason: string(input.reason) } : {}),
      };
      return success(await (await kuaidi100(env)).cancelLabel(payload));
    }
    if (path === '/admin/providers/kuaimai/bind') {
      const input = object(body.input ?? body);
      const config = await providerConfig(env);
      const settings = kuaidi100Settings(config);
      const sn = string(input.sn) ?? settings.kuaimaiDeviceSn;
      if (!sn) return failure(400, 'SN_REQUIRED', 'KuaiMai printer serial number (sn) is required');
      const deviceKey = string(input.deviceKey) ?? settings.kuaimaiDeviceKey ?? undefined;
      return success(await (await kuaimai(env)).bindDevice({
        sn,
        ...(deviceKey ? { deviceKey } : {}),
        ...(string(input.bindName) ? { bindName: string(input.bindName)! } : {}),
        ...(string(input.noteName) ? { noteName: string(input.noteName)! } : {}),
      }));
    }
    if (path === '/admin/providers/kuaimai/status') {
      const input = object(body.input ?? body);
      const config = await providerConfig(env);
      const settings = kuaidi100Settings(config);
      const sns = Array.isArray(input.sns)
        ? input.sns.map(string).filter((v): v is string => Boolean(v))
        : string(input.sn)
          ? [string(input.sn)!]
          : settings.kuaimaiDeviceSn
            ? [settings.kuaimaiDeviceSn]
            : [];
      if (sns.length === 0) return failure(400, 'SN_REQUIRED', 'KuaiMai printer serial number (sn) is required');
      return success(await (await kuaimai(env)).batchStatus(sns));
    }
    if (path === '/admin/providers/kuaimai/print-pickup-label') {
      const storedCfg = await getNativePluginConfig(env, 'shipping');
      const settings = kuaidi100Settings(storedCfg?.config ?? {});
      const sn = string(body.sn) ?? string(body.kuaimaiSn) ?? settings.kuaimaiDeviceSn;
      if (!sn) return failure(400, 'SN_REQUIRED', 'KuaiMai printer SN is required');
      const labelObj = object(body.pickupLabel ?? body);
      const trackingNumber = string(labelObj.trackingNumber);
      if (!trackingNumber) return failure(400, 'TRACKING_NUMBER_REQUIRED', 'trackingNumber is required');
      const pickupLabel: PickupLabelData = {
        orderId: string(labelObj.orderId) ?? 'MANUAL',
        carrierName: string(labelObj.carrierName) ?? 'Express',
        trackingNumber,
        bulkpen: string(labelObj.bulkpen),
        destName: string(labelObj.destName),
        pkgName: string(labelObj.pkgName),
        recipientName: string(labelObj.recipientName) ?? '',
        recipientMobile: string(labelObj.recipientMobile) ?? '',
        recipientAddress: string(labelObj.recipientAddress) ?? '',
        senderName: string(labelObj.senderName) ?? settings.senderName ?? '',
        senderMobile: string(labelObj.senderMobile) ?? settings.senderMobile ?? '',
        senderAddress: string(labelObj.senderAddress) ?? settings.senderAddress ?? '',
        cargo: string(labelObj.cargo) ?? settings.defaultCargo ?? 'Goods',
        remark: string(labelObj.remark),
        payMode: (string(labelObj.payMode) === 'online' ? 'online' : 'offline') as 'online' | 'offline',
        ...(string(labelObj.labelUrl) ? { labelUrl: string(labelObj.labelUrl) } : {}),
        ...(Array.isArray(labelObj.labelImages) ? { labelImages: labelObj.labelImages.map(string).filter((v): v is string => Boolean(v)) } : {}),
      };
      const dispatched = await dispatchKuaiMaiPickupLabel(env, sn, pickupLabel, settings, string(body.templateId));
      const kmRes = dispatched.response;
      const kmData = object(kmRes.data);
      const jobIds = Array.isArray(kmData.jobIds) ? kmData.jobIds.map(String) : [];
      return success({ sn, trackingNumber, officialImageUsed: dispatched.officialImageUsed, kuaimaiJobIds: jobIds, providerResponse: kmRes });
    }
    if (path === '/admin/providers/kuaimai/print-images') {
      const input = object(body.input ?? body);
      const config = await providerConfig(env);
      const settings = kuaidi100Settings(config);
      const sn = string(input.sn) ?? settings.kuaimaiDeviceSn;
      if (!sn) return failure(400, 'SN_REQUIRED', 'KuaiMai printer serial number (sn) is required');
      const imagesBase64 = Array.isArray(input.imagesBase64)
        ? input.imagesBase64.map(string).filter((v): v is string => Boolean(v))
        : [];
      if (imagesBase64.length === 0) return failure(400, 'IMAGES_REQUIRED', 'imagesBase64 is required');
      const widthMm = Number(input.widthMm);
      const heightMm = Number(input.heightMm);
      const printTimes = Number(input.printTimes);
      return success(await (await kuaimai(env)).printLabelImages({
        sn,
        imagesBase64,
        widthMm: Number.isFinite(widthMm) && widthMm > 0 ? widthMm : settings.kuaimaiLabelWidthMm,
        heightMm: Number.isFinite(heightMm) && heightMm > 0 ? heightMm : settings.kuaimaiLabelHeightMm,
        printTimes: Number.isInteger(printTimes) && printTimes > 0 ? printTimes : 1,
      }));
    }
    if (path === '/admin/providers/kuaidi100/pickup-orders') {
      const reference = string(body.reference);
      const orderId = await requireOrder();
      if (orderId instanceof Response) return orderId;
      if (!reference || reference.length > 32) return failure(400, 'REFERENCE_INVALID', 'reference is required and must not exceed 32 characters');
      const input = { ...object(body.input), thirdOrderId: reference };
      return success(await providerCreate(env, 'kuaidi100', reference, 'pickup.order', orderId, input, async () => (await kuaidi100(env)).createPickup(input)));
    }
    if (path === '/admin/providers/kuaidi100/tracking/query') return success(await (await kuaidi100(env)).query(object(body.input)));
    if (path === '/admin/providers/kuaidi100/tracking/subscribe') return success(await (await kuaidi100(env)).subscribe(body));
    if (path === '/admin/providers/fourpx/orders') {
      const reference = string(body.reference);
      const orderId = await requireOrder();
      if (orderId instanceof Response) return orderId;
      if (!reference) return failure(400, 'REFERENCE_REQUIRED', 'reference is required');
      const input = { ...object(body.input), ref_no: reference };
      return success(await providerCreate(env, 'fourpx', reference, 'order.create', orderId, input, async () => (await fourpx(env)).create(input)));
    }
    if (path === '/admin/providers/fourpx/orders/get') return success(await (await fourpx(env)).get(object(body.input)));
    if (path === '/admin/providers/fourpx/orders/cancel') return success(await (await fourpx(env)).cancel(body));
    if (path === '/admin/providers/fourpx/labels') return success(await (await fourpx(env)).label(object(body.input)));
    if (path === '/admin/providers/fourpx/tracking') {
      const deliveryOrderNo = string(body.deliveryOrderNo);
      if (!deliveryOrderNo) return failure(400, 'TRACKING_NUMBER_REQUIRED', 'deliveryOrderNo is required');
      return success(await (await fourpx(env)).tracking({ deliveryOrderNo }));
    }
    if (path === '/admin/providers/operations/status') {
      const provider = string(body.provider);
      const operation = string(body.operation);
      const reference = string(body.reference);
      if (!provider || !operation || !reference) return failure(400, 'OPERATION_ID_REQUIRED', 'provider, operation and reference are required');
      const row = await env.DB.prepare(
        `SELECT provider_key, operation, merchant_reference, order_id, state, external_order_id, tracking_number,
          error_code, error_message, created_at, updated_at FROM native_shipping_provider_orders
         WHERE provider_key = ?1 AND operation = ?2 AND merchant_reference = ?3`,
      ).bind(provider, operation, reference).first();
      return row ? success(row) : failure(404, 'OPERATION_NOT_FOUND', 'Shipping provider operation not found');
    }
    if (path === '/admin/providers/operations/resolve') {
      const provider = string(body.provider);
      const operation = string(body.operation);
      const reference = string(body.reference);
      const resolution = string(body.resolution)?.toUpperCase();
      const reason = string(body.reason);
      if (!provider || !operation || !reference || !['COMPLETED', 'FAILED', 'UNKNOWN'].includes(resolution ?? '')) return failure(400, 'RESOLUTION_INVALID', 'provider, operation, reference and a valid resolution are required');
      if (!reason) return failure(400, 'RESOLUTION_REASON_REQUIRED', 'reason is required for reconciliation audit');
      if (resolution === 'FAILED' && body.confirmRetryRisk !== true) return failure(400, 'RETRY_RISK_CONFIRMATION_REQUIRED', 'confirmRetryRisk must be true before allowing another create attempt');
      if (resolution === 'COMPLETED' && !string(body.externalOrderId) && !string(body.trackingNumber)) return failure(400, 'RESOLUTION_EVIDENCE_REQUIRED', 'externalOrderId or trackingNumber is required to confirm completion');
      if (resolution === 'UNKNOWN') {
        const leaseCutoff = new Date(Date.now() - 15 * 60_000).toISOString();
        const expired = await env.DB.prepare(
          `UPDATE native_shipping_provider_orders SET state = 'UNKNOWN', error_code = 'PROCESSING_LEASE_EXPIRED',
            error_message = ?1, updated_at = ?2 WHERE provider_key = ?3 AND operation = ?4 AND merchant_reference = ?5
            AND state = 'PROCESSING' AND updated_at <= ?6`,
        ).bind(reason, new Date().toISOString(), provider, operation, reference, leaseCutoff).run();
        return (expired.meta.changes ?? 0) === 1 ? success({ resolved: true, state: 'UNKNOWN' }) : failure(409, 'OPERATION_NOT_RESOLVABLE', 'The operation is still active or is not processing');
      }
      const resolutionResponse = JSON.stringify({ manuallyResolved: true, state: resolution, reason, externalOrderId: string(body.externalOrderId), trackingNumber: string(body.trackingNumber) });
      const updated = await env.DB.prepare(
        `UPDATE native_shipping_provider_orders SET state = ?1, external_order_id = COALESCE(?2, external_order_id),
          tracking_number = COALESCE(?3, tracking_number), response_json = ?4,
          error_code = 'MANUALLY_RESOLVED', error_message = ?5, updated_at = ?6
         WHERE provider_key = ?7 AND operation = ?8 AND merchant_reference = ?9 AND state = 'UNKNOWN'`,
      ).bind(resolution, string(body.externalOrderId), string(body.trackingNumber), resolutionResponse, reason, new Date().toISOString(), provider, operation, reference).run();
      return (updated.meta.changes ?? 0) === 1 ? success({ resolved: true, state: resolution }) : failure(409, 'OPERATION_NOT_RESOLVABLE', 'The operation is not awaiting reconciliation');
    }
    return failure(404, 'NOT_FOUND', 'Shipping provider route not found');
  } catch (error) { return providerFailure(error); }
}

async function kuaidi100Webhook(request: Request, env: NativeShippingEnv): Promise<Response> {
  const rawBody = await request.text();
  const form = new URLSearchParams(rawBody);
  const rawParam = form.get('param') ?? '';
  const signature = form.get('sign') ?? request.headers.get('x-kuaidi100-sign') ?? '';
  const config: JsonObject = await providerConfig(env).catch(() => ({}));
  const salt = string(config.kuaidi100CallbackSalt) ?? '';
  if (!rawParam || !signature || !salt || !constantTimeTextEqual(signKuaidi100Webhook(rawParam, salt), signature.toUpperCase())) {
    return Response.json({ result: false, returnCode: '401', message: 'Invalid signature' }, { status: 401 });
  }
  let event: JsonObject;
  try { event = object(JSON.parse(rawParam)); } catch { return Response.json({ result: false, returnCode: '400', message: 'Invalid callback payload' }, { status: 400 }); }
  const eventHash = await sha256Hex(rawParam);
  const now = new Date().toISOString();
  const claim = await env.DB.prepare(
    `INSERT OR IGNORE INTO native_shipping_provider_webhook_events
     (id, provider_key, event_hash, payload_json, processing_state, received_at, updated_at)
     VALUES (?1, 'kuaidi100', ?2, ?3, 'PROCESSING', ?4, ?4)`,
  ).bind(crypto.randomUUID(), eventHash, JSON.stringify(event), now).run();
  if ((claim.meta.changes ?? 0) !== 1) {
    const existing = await env.DB.prepare(
      `SELECT processing_state, updated_at FROM native_shipping_provider_webhook_events
       WHERE provider_key = 'kuaidi100' AND event_hash = ?1`,
    ).bind(eventHash).first<{ processing_state: string; updated_at: string }>();
    const leaseCutoff = new Date(Date.now() - 5 * 60_000).toISOString();
    if (existing?.processing_state === 'APPLIED') {
      return Response.json({ result: true, returnCode: '200', message: 'success', duplicate: true }, { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-shipping-1.1.0' } });
    }
    if (existing?.processing_state === 'PROCESSING' && existing.updated_at > leaseCutoff) {
      return Response.json({ result: false, returnCode: '503', message: 'Callback is still processing; retry later' }, { status: 503, headers: { 'retry-after': '300' } });
    }
    const reclaimed = await env.DB.prepare(
      `UPDATE native_shipping_provider_webhook_events SET processing_state = 'PROCESSING', last_error = NULL, updated_at = ?1
       WHERE provider_key = 'kuaidi100' AND event_hash = ?2
         AND (processing_state IN ('UNMATCHED', 'FAILED') OR (processing_state = 'PROCESSING' AND updated_at <= ?3))`,
    ).bind(now, eventHash, leaseCutoff).run();
    if ((reclaimed.meta.changes ?? 0) !== 1) return Response.json({ result: true, returnCode: '200', message: 'success', duplicate: true });
  }
  try {
    const lastResult = object(event.lastResult);
    const trackingNumber = string(lastResult.nu) ?? string(lastResult.number);
    let matchedOrderId: string | null = null;
    if (trackingNumber) {
      const operation = await env.DB.prepare(
        `SELECT id, order_id, response_json FROM native_shipping_provider_orders
         WHERE provider_key IN ('kuaidi100', 'yunyang') AND tracking_number = ?1
         ORDER BY updated_at DESC LIMIT 1`,
      ).bind(trackingNumber).first<{ id: string; order_id: string; response_json: string | null }>();
      matchedOrderId = operation?.order_id ?? null;
      if (!matchedOrderId) {
        // Shipments recorded directly by the admin ship flow (no provider
        // operation row) still receive pushes: fall back to the shipment.
        const shipment = await env.DB.prepare(
          'SELECT order_id FROM native_shipments WHERE tracking_number = ?1 ORDER BY created_at DESC LIMIT 1',
        ).bind(trackingNumber).first<{ order_id: string }>();
        matchedOrderId = shipment?.order_id ?? null;
      }
      if (matchedOrderId) {
        const overallStatus = callbackStatus(event, lastResult);
        const pushEvents = callbackEvents(lastResult, overallStatus);
        const syncedAt = new Date().toISOString();
        if (!matchedOrderId.startsWith('ADHOC-')) {
          await upsertSupplierShipment(env.DB, {
            orderId: matchedOrderId,
            carrierCode: string(lastResult.com),
            carrierName: string(lastResult.com),
            trackingNumber,
            status: overallStatus,
            lastCheckedAt: syncedAt,
            events: pushEvents,
          });
        }
        if (operation) {
          const existingResp = object(json(operation.response_json));
          const savedMeta = object(existingResp._meta);
          const rawData = Array.isArray(lastResult.data) ? lastResult.data : [];
          const normalizedEvents = rawData
            .map((entry) => {
              const rec = object(entry);
              const time = string(rec.ftime) ?? string(rec.time) ?? '';
              const context = string(rec.context) ?? '';
              const location = string(rec.location);
              return context ? { time, context, ...(location ? { location } : {}) } : null;
            })
            .filter((v): v is { time: string; context: string; location?: string } => Boolean(v));
          let pushStage = mapKuaidi100QueryState(lastResult.state);
          if (normalizedEvents.length > 0 && pushStage === 'AWAITING_PICKUP') {
            pushStage = 'IN_TRANSIT';
          }
          const mergedResp: JsonObject = {
            ...existingResp,
            _meta: {
              ...savedMeta,
              trackingStage: pushStage,
              latestEventText: normalizedEvents[0]?.context ?? string(savedMeta.latestEventText) ?? null,
              latestEventTime: normalizedEvents[0]?.time ?? string(savedMeta.latestEventTime) ?? null,
              ...(normalizedEvents.length > 0 ? { trackingEvents: normalizedEvents.slice(0, 30) } : {}),
              lastTrackedAt: syncedAt,
            },
          };
          await env.DB.prepare(
            `UPDATE native_shipping_provider_orders SET response_json = ?1, updated_at = ?2 WHERE id = ?3`,
          ).bind(JSON.stringify(mergedResp), syncedAt, operation.id).run();
        }
      }
    }
    await env.DB.prepare(
      `UPDATE native_shipping_provider_webhook_events SET processing_state = ?1, matched_order_id = ?2, updated_at = ?3
       WHERE provider_key = 'kuaidi100' AND event_hash = ?4`,
    ).bind(matchedOrderId ? 'APPLIED' : 'UNMATCHED', matchedOrderId, new Date().toISOString(), eventHash).run();
    if (!matchedOrderId) {
      return Response.json({ result: false, returnCode: '503', message: 'Shipment mapping is not ready; retry later', matched: false }, { status: 503, headers: { 'retry-after': '1800', 'x-jiffoo-runtime': 'cloudflare-native-d1-shipping-1.1.0' } });
    }
    return Response.json({ result: true, returnCode: '200', message: 'success', matched: true }, { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-shipping-1.1.0' } });
  } catch (error) {
    await env.DB.prepare(
      `UPDATE native_shipping_provider_webhook_events SET processing_state = 'FAILED', last_error = ?1, updated_at = ?2
       WHERE provider_key = 'kuaidi100' AND event_hash = ?3 AND processing_state = 'PROCESSING'`,
    ).bind(error instanceof Error ? error.message.slice(0, 500) : 'Shipment projection failed', new Date().toISOString(), eventHash).run().catch(() => undefined);
    return Response.json({ result: false, returnCode: '500', message: 'Shipment projection failed' }, { status: 500 });
  }
}

async function kuaidi100BorderWebhook(request: Request, env: NativeShippingEnv): Promise<Response> {
  const url = new URL(request.url);
  const ref = url.searchParams.get('ref')?.trim() ?? '';
  const sig = url.searchParams.get('sig')?.trim() ?? '';
  const stored = await getNativePluginConfig(env, 'shipping');
  const settings = kuaidi100Settings(stored?.config ?? {});
  if (!ref || !sig || !settings.secret) {
    return Response.json({ result: false, returnCode: '401', message: 'Invalid signature' }, { status: 401 });
  }
  const expected = await borderCallbackToken(settings.secret, ref);
  if (!constantTimeTextEqual(expected, sig.toLowerCase())) {
    return Response.json({ result: false, returnCode: '401', message: 'Invalid signature' }, { status: 401 });
  }
  const rawBody = await request.text();
  let payload: JsonObject = {};
  if (rawBody.trim().startsWith('{')) {
    payload = object(json(rawBody));
  } else {
    const form = new URLSearchParams(rawBody);
    const paramRaw = form.get('param');
    if (paramRaw) {
      payload = object(json(paramRaw));
    } else {
      for (const [k, v] of form.entries()) payload[k] = v;
    }
  }
  const meta = extractKuaidi100BorderOrderMeta(payload);
  const row = await env.DB.prepare(
    `SELECT id, tracking_number, response_json FROM native_shipping_provider_orders
     WHERE provider_key = 'kuaidi100' AND operation = 'pickup.order'
       AND (merchant_reference = ?1 OR order_id = ?1 OR (?2 != '' AND tracking_number = ?2))
     ORDER BY updated_at DESC LIMIT 1`,
  ).bind(ref, meta.trackingNumber ?? '').first<{ id: string; tracking_number: string | null; response_json: string | null }>();
  if (!row) {
    return Response.json({ result: true, returnCode: '200', message: 'accepted', matched: false });
  }
  const existingResp = object(json(row.response_json));
  const savedMeta = object(existingResp._meta);
  const labelUrl = meta.labelUrl ?? string(savedMeta.labelUrl);
  const labelImages = meta.labelImages.length > 0
    ? meta.labelImages
    : (Array.isArray(savedMeta.labelImages) ? savedMeta.labelImages.map(string).filter((v): v is string => Boolean(v)) : []);
  let officialLabelPrinted = savedMeta.officialLabelPrinted === true;
  let awaitingOfficialLabel = savedMeta.awaitingOfficialLabel === true;
  const kuaimaiPrintRequested = savedMeta.kuaimaiPrintRequested !== false;
  const targetKuaiMaiSn = string(savedMeta.kuaimaiSn) ?? settings.kuaimaiDeviceSn;
  const trackingNumber = row.tracking_number ?? meta.trackingNumber ?? '';
  if ((labelUrl || labelImages.length > 0) && !officialLabelPrinted && kuaimaiPrintRequested && settings.kuaimaiEnabled && targetKuaiMaiSn) {
    try {
      const dispatched = await dispatchKuaiMaiPickupLabel(env, targetKuaiMaiSn, {
        orderId: ref,
        carrierName: string(savedMeta.carrierName) ?? 'Express',
        trackingNumber,
        bulkpen: meta.bulkpen,
        destName: meta.destName,
        pkgName: meta.pkgName,
        recipientName: string(savedMeta.recName) ?? '',
        recipientMobile: string(savedMeta.recMobile) ?? '',
        recipientAddress: string(savedMeta.recAddr) ?? '',
        senderName: string(savedMeta.sendName) ?? settings.senderName ?? '',
        senderMobile: string(savedMeta.sendMobile) ?? settings.senderMobile ?? '',
        senderAddress: string(savedMeta.sendAddr) ?? settings.senderAddress ?? '',
        cargo: string(savedMeta.cargo) ?? settings.defaultCargo ?? 'Goods',
        remark: string(savedMeta.remark),
        payMode: string(savedMeta.payMode) === 'offline' ? 'offline' : 'online',
        labelUrl,
        labelImages,
      }, settings);
      if (dispatched.officialImageUsed || awaitingOfficialLabel) {
        officialLabelPrinted = true;
        awaitingOfficialLabel = false;
      }
    } catch {
      // Do not fail Kuaidi100 callback on printer error; labelUrl is still persisted for reprint.
    }
  }
  const borderData = object(payload.data);
  const borderStatusRaw = String(borderData.status ?? payload.status ?? '').trim();
  const currentSavedStage = string(savedMeta.trackingStage);
  let borderStageUpdate: LogisticsStage | null = null;
  if (borderStatusRaw === '10' || borderStatusRaw === '2') {
    borderStageUpdate = 'PICKED_UP';
  } else if (borderStatusRaw === '99' || borderStatusRaw === '13') {
    borderStageUpdate = 'CANCELLED';
  }
  const shouldApplyBorderStage = Boolean(
    borderStageUpdate
    && (!currentSavedStage || currentSavedStage === 'AWAITING_PICKUP' || borderStageUpdate === 'CANCELLED'),
  );
  const mergedResp: JsonObject = {
    ...existingResp,
    ...(labelUrl ? { label: labelUrl } : {}),
    _meta: {
      ...savedMeta,
      ...(labelUrl ? { labelUrl } : {}),
      ...(labelImages.length > 0 ? { labelImages } : {}),
      ...(shouldApplyBorderStage && borderStageUpdate ? { trackingStage: borderStageUpdate } : {}),
      officialLabelPrinted,
      awaitingOfficialLabel,
      lastBorderCallbackAt: new Date().toISOString(),
    },
  };
  await env.DB.prepare(
    `UPDATE native_shipping_provider_orders
     SET tracking_number = COALESCE(NULLIF(tracking_number, ''), NULLIF(?1, '')),
         response_json = ?2,
         updated_at = ?3
     WHERE id = ?4`,
  ).bind(trackingNumber, JSON.stringify(mergedResp), new Date().toISOString(), row.id).run();
  return Response.json({ result: true, returnCode: '200', message: '成功', matched: true, officialLabelPrinted });
}

function calculate(body: ShippingRequest): { methods: typeof manualMethod[]; requiresShipping: boolean } | null {
  if (!Array.isArray(body.items)) return null;
  const requiresShipping = body.items.some((item) => {
    const productKind = typeof item === 'object' && item !== null
      ? (item as ShippingItem).productKind
      : undefined;
    return productKind === 'goods' || productKind === 'consumable';
  });
  return { methods: requiresShipping ? [manualMethod] : [], requiresShipping };
}

/**
 * Carrier picker + tracking auto-detection for the admin ship dialog.
 * Gated on the shipping plugin being enabled so instances without the
 * plugin keep serving plain 404s and the dialog falls back to free text.
 */
async function adminShipForm(request: Request, env: NativeShippingEnv, path: string): Promise<Response | null> {
  const isForm = path === '/admin/ship-form' && request.method === 'GET';
  const isDetect = path === '/admin/carriers/detect' && request.method === 'POST';
  if (!isForm && !isDetect) return null;
  const administrator = await authenticateNativeAdmin(request, env);
  if (!administrator) return failure(401, 'UNAUTHORIZED', 'Administrator authentication is required');
  const stored = await getNativePluginConfig(env, 'shipping');
  if (!stored?.enabled) return failure(404, 'PLUGIN_DISABLED', 'The shipping plugin is not enabled');
  if (isForm) {
    const kuaidi100 = kuaidi100Settings(stored.config);
    const carriers = SHIPPING_CARRIERS
      .filter((carrier) => carrier.defaultEnabled)
      .sort((left, right) => left.sortOrder - right.sortOrder)
      .map((carrier) => ({
        code: carrier.code,
        name: carrier.name,
        nameZh: carrier.nameZh,
        aliases: carrier.aliases ?? [],
        trackingUrlTemplate: carrier.trackingUrlTemplate ?? null,
        kuaidi100Code: kuaidi100.enabled ? carrier.kuaidi100Code ?? null : null,
      }));
    return success({
      available: carriers.length > 0,
      carriers,
      defaultCarrierCode: carriers[0]?.code ?? null,
      kuaidi100: { enabled: kuaidi100.enabled, callbackConfigured: Boolean(kuaidi100.callbackUrl) },
      cloudPrint: cloudPrintSummary(kuaidi100, stored.config),
    });
  }
  const body = object(await request.json<unknown>().catch(() => null));
  const trackingNumber = string(body.trackingNumber);
  if (!trackingNumber) return failure(400, 'TRACKING_NUMBER_REQUIRED', 'trackingNumber is required');
  const candidates = detectCarriers(trackingNumber);
  return success({
    candidates: candidates.map((candidate) => ({
      code: candidate.code,
      name: candidate.name,
      nameZh: candidate.nameZh,
      confidence: candidate.confidence,
    })),
    trackingNumber,
  });
}

type WaybillPrintMode = 'browser' | 'kuaimai' | 'kuaidi100_cloud';

const VALID_PAY_TYPES = new Set(['SHIPPER', 'CONSIGNEE', 'MONTHLY', 'THIRDPARTY']);
const VALID_PRINT_MODES = new Set<WaybillPrintMode>(['browser', 'kuaimai', 'kuaidi100_cloud']);

function normalizePayType(value: unknown): string {
  const normalized = string(value)?.toUpperCase();
  return normalized && VALID_PAY_TYPES.has(normalized) ? normalized : 'SHIPPER';
}

function normalizePrintMode(value: unknown): WaybillPrintMode | null {
  const normalized = string(value)?.toLowerCase() as WaybillPrintMode | undefined;
  return normalized && VALID_PRINT_MODES.has(normalized) ? normalized : null;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

interface CarrierWaybillAccount {
  partnerId?: string;
  partnerKey?: string;
  partnerSecret?: string;
  net?: string;
  tempId?: string;
  payType?: string;
  expType?: string;
}

interface Kuaidi100RuntimeSettings {
  enabled: boolean;
  key: string | null;
  secret: string | null;
  customer: string | null;
  callbackUrl: string | null;
  callbackSalt: string | null;
  environment: 'test' | 'live';
  apiBaseUrl: string | null;
  pollBaseUrl: string | null;
  printMode: WaybillPrintMode | null;
  pickupPayMode: 'online' | 'offline';
  printerSiid: string | null;
  defaultCarrier: string | null;
  partnerId: string | null;
  partnerKey: string | null;
  partnerSecret: string | null;
  net: string | null;
  tempId: string | null;
  payType: string;
  expType: string;
  senderName: string | null;
  senderMobile: string | null;
  senderAddress: string | null;
  defaultCargo: string | null;
  carrierAccounts: Record<string, CarrierWaybillAccount>;
  kuaimaiEnabled: boolean;
  kuaimaiAppId: string | null;
  kuaimaiAppSecret: string | null;
  kuaimaiDeviceSn: string | null;
  kuaimaiDeviceKey: string | null;
  kuaimaiLabelWidthMm: number;
  kuaimaiLabelHeightMm: number;
  kuaimaiTemplateId: string | null;
  kuaimaiTemplateTableName: string;
  kuaimaiApiBaseUrl: string | null;
}

function parseCarrierAccountsJson(raw: unknown): Record<string, CarrierWaybillAccount> {
  let source: unknown = raw;
  if (typeof raw === 'string' && raw.trim()) {
    try { source = JSON.parse(raw); } catch { return {}; }
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {};
  const result: Record<string, CarrierWaybillAccount> = {};
  for (const [rawKey, entry] of Object.entries(source as Record<string, unknown>)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const rec = entry as JsonObject;
    const key = rawKey.trim().toLowerCase();
    if (!key) continue;
    const matched = getCarrier(key) ?? SHIPPING_CARRIERS.find((c) => c.kuaidi100Code === key);
    const canonical = matched?.code ?? key;
    const partnerId = string(rec.partnerId);
    const partnerKey = string(rec.partnerKey);
    const partnerSecret = string(rec.partnerSecret);
    const net = string(rec.net);
    const tempId = string(rec.tempId);
    const payType = string(rec.payType);
    const expType = string(rec.expType);
    result[canonical] = {
      ...(partnerId ? { partnerId } : {}),
      ...(partnerKey ? { partnerKey } : {}),
      ...(partnerSecret ? { partnerSecret } : {}),
      ...(net ? { net } : {}),
      ...(tempId ? { tempId } : {}),
      ...(payType ? { payType: normalizePayType(payType) } : {}),
      ...(expType ? { expType } : {}),
    };
  }
  return result;
}

function resolveCarrierWaybillAccount(
  settings: Kuaidi100RuntimeSettings,
  carrierCode: string | null,
): {
  partnerId: string | null;
  partnerKey: string | null;
  partnerSecret: string | null;
  net: string | null;
  tempId: string | null;
  payType: string;
  expType: string;
} {
  const normalized = carrierCode?.trim().toLowerCase() ?? null;
  const profile = normalized ? settings.carrierAccounts[normalized] : undefined;
  const matchesGlobalCarrier = !normalized || !settings.defaultCarrier || normalized === settings.defaultCarrier;
  return {
    partnerId: profile?.partnerId ?? (matchesGlobalCarrier ? settings.partnerId : null) ?? settings.partnerId,
    partnerKey: profile?.partnerKey ?? (matchesGlobalCarrier ? settings.partnerKey : null),
    partnerSecret: profile?.partnerSecret ?? (matchesGlobalCarrier ? settings.partnerSecret : null),
    net: profile?.net ?? (matchesGlobalCarrier ? settings.net : null),
    tempId: profile?.tempId
      ?? (matchesGlobalCarrier ? settings.tempId : null)
      ?? (normalized ? defaultKuaidi100TempIdFor(normalized) : null)
      ?? settings.tempId,
    payType: profile?.payType ?? settings.payType,
    expType: profile?.expType ?? settings.expType,
  };
}

export function kuaidi100Settings(config: JsonObject): Kuaidi100RuntimeSettings {
  const width = Number(config.kuaimaiLabelWidthMm);
  const height = Number(config.kuaimaiLabelHeightMm);
  return {
    enabled: config.kuaidi100Enabled === true,
    key: string(config.kuaidi100Key),
    secret: string(config.kuaidi100Secret),
    customer: string(config.kuaidi100Customer),
    callbackUrl: string(config.kuaidi100CallbackUrl),
    callbackSalt: string(config.kuaidi100CallbackSalt),
    environment: config.mode === 'test' ? 'test' : 'live',
    apiBaseUrl: string(config.kuaidi100ApiBaseUrl),
    pollBaseUrl: string(config.kuaidi100PollBaseUrl),
    printMode: normalizePrintMode(config.kuaidi100PrintMode),
    pickupPayMode: string(config.kuaidi100PickupPayMode) === 'offline' ? 'offline' : 'online',
    printerSiid: string(config.kuaidi100PrinterSiid),
    defaultCarrier: string(config.kuaidi100DefaultCarrier)?.toLowerCase() ?? null,
    partnerId: string(config.kuaidi100PartnerId),
    partnerKey: string(config.kuaidi100PartnerKey),
    partnerSecret: string(config.kuaidi100PartnerSecret),
    net: string(config.kuaidi100Net),
    tempId: string(config.kuaidi100TempId),
    payType: normalizePayType(config.kuaidi100PayType),
    expType: string(config.kuaidi100ExpType) ?? '标准快递',
    senderName: string(config.kuaidi100SenderName),
    senderMobile: string(config.kuaidi100SenderMobile),
    senderAddress: string(config.kuaidi100SenderAddress),
    defaultCargo: string(config.kuaidi100DefaultCargo),
    carrierAccounts: parseCarrierAccountsJson(config.kuaidi100CarrierAccountsJson),
    kuaimaiEnabled: config.kuaimaiEnabled === true,
    kuaimaiAppId: string(config.kuaimaiAppId),
    kuaimaiAppSecret: string(config.kuaimaiAppSecret),
    kuaimaiDeviceSn: string(config.kuaimaiDeviceSn),
    kuaimaiDeviceKey: string(config.kuaimaiDeviceKey),
    kuaimaiLabelWidthMm: Number.isFinite(width) && width > 0 ? Math.round(width) : 76,
    kuaimaiLabelHeightMm: Number.isFinite(height) && height > 0 ? Math.round(height) : 130,
    kuaimaiTemplateId: string(config.kuaimaiTemplateId),
    kuaimaiTemplateTableName: string(config.kuaimaiTemplateTableName) ?? 'waybill',
    kuaimaiApiBaseUrl: string(config.kuaimaiApiBaseUrl),
  };
}

function cloudPrintSummary(settings: Kuaidi100RuntimeSettings, rawConfig?: JsonObject): JsonObject {
  const yunyangReady = rawConfig ? isYunyangReady(rawConfig) : false;
  const configuredCarriers = Object.entries(settings.carrierAccounts)
    .filter(([, account]) => Boolean(account.partnerId))
    .map(([code]) => code);
  const effectiveDefaultCarrier = settings.defaultCarrier ?? configuredCarriers[0] ?? null;
  const resolvedDefault = resolveCarrierWaybillAccount(settings, effectiveDefaultCarrier);
  const hasAnyPartnerId = Boolean(settings.partnerId || configuredCarriers.length > 0);
  const hasAnyTempId = Boolean(settings.tempId || resolvedDefault.tempId);

  const baseMissing: string[] = [];
  if (!settings.enabled) baseMissing.push('kuaidi100Enabled');
  if (!settings.key) baseMissing.push('kuaidi100Key');
  if (!settings.secret) baseMissing.push('kuaidi100Secret');
  if (!hasAnyPartnerId) baseMissing.push('kuaidi100PartnerId');
  if (!hasAnyTempId) baseMissing.push('kuaidi100TempId');
  if (!settings.senderName) baseMissing.push('kuaidi100SenderName');
  if (!settings.senderMobile) baseMissing.push('kuaidi100SenderMobile');
  if (!settings.senderAddress) baseMissing.push('kuaidi100SenderAddress');

  const cloudMissing = [...baseMissing, ...(!settings.printerSiid ? ['kuaidi100PrinterSiid'] : [])];
  const kuaimaiMissing = [
    ...baseMissing,
    ...(!settings.kuaimaiEnabled ? ['kuaimaiEnabled'] : []),
    ...(!settings.kuaimaiAppId ? ['kuaimaiAppId'] : []),
    ...(!settings.kuaimaiAppSecret ? ['kuaimaiAppSecret'] : []),
    ...(!settings.kuaimaiDeviceSn ? ['kuaimaiDeviceSn'] : []),
  ];

  const browserReady = baseMissing.length === 0;
  const kuaidi100CloudReady = cloudMissing.length === 0;
  const kuaimaiReady = kuaimaiMissing.length === 0;

  const defaultMode: WaybillPrintMode = settings.printMode
    ?? (kuaimaiReady ? 'kuaimai' : kuaidi100CloudReady ? 'kuaidi100_cloud' : 'browser');

  const carrierProfiles: Record<string, JsonObject> = {};
  for (const carrier of SHIPPING_CARRIERS) {
    if (!carrier.kuaidi100Code) continue;
    const resolved = resolveCarrierWaybillAccount(settings, carrier.code);
    carrierProfiles[carrier.code] = {
      configured: Boolean(resolved.partnerId && resolved.tempId),
      hasPartnerId: Boolean(resolved.partnerId),
      tempId: resolved.tempId,
      payType: resolved.payType,
      expType: resolved.expType,
    };
  }

  const senderMissing: string[] = [];
  if (!settings.senderName) senderMissing.push('kuaidi100SenderName');
  if (!settings.senderMobile) senderMissing.push('kuaidi100SenderMobile');
  if (!settings.senderAddress) senderMissing.push('kuaidi100SenderAddress');

  const pickupMissing: string[] = [];
  if (!settings.enabled && !yunyangReady) pickupMissing.push('kuaidi100Enabled');
  if (!yunyangReady) {
    if (!settings.key) pickupMissing.push('kuaidi100Key');
    if (!settings.secret) pickupMissing.push('kuaidi100Secret');
  }
  pickupMissing.push(...senderMissing);

  const kuaidi100PickupReady = settings.enabled && Boolean(settings.key && settings.secret) && senderMissing.length === 0;
  const yunyangPickupReady = yunyangReady && senderMissing.length === 0;

  return {
    enabled: settings.enabled || yunyangReady,
    ready: browserReady || kuaimaiReady || kuaidi100CloudReady,
    defaultMode,
    missingFields: cloudMissing,
    activeMissingFields: defaultMode === 'kuaimai'
      ? kuaimaiMissing
      : defaultMode === 'kuaidi100_cloud'
        ? cloudMissing
        : baseMissing,
    printerSiid: settings.printerSiid,
    defaultCarrierCode: effectiveDefaultCarrier,
    defaultExpType: settings.expType,
    defaultPayType: settings.payType,
    defaultCargo: settings.defaultCargo,
    senderConfigured: senderMissing.length === 0,
    carrierProfiles,
    pickup: {
      enabled: settings.enabled || yunyangReady,
      ready: kuaidi100PickupReady || yunyangPickupReady,
      missingFields: pickupMissing,
      defaultPayMode: settings.pickupPayMode,
      kuaidi100Ready: kuaidi100PickupReady,
      yunyangReady: yunyangPickupReady,
      defaultPlatform: kuaidi100PickupReady ? 'kuaidi100' : (yunyangPickupReady ? 'yunyang' : 'kuaidi100'),
      kuaimaiReady: settings.kuaimaiEnabled && Boolean(settings.kuaimaiAppId && settings.kuaimaiAppSecret && settings.kuaimaiDeviceSn),
      kuaimaiDeviceSn: settings.kuaimaiDeviceSn,
    },
    browser: { ready: browserReady, missingFields: baseMissing },
    kuaimai: {
      enabled: settings.kuaimaiEnabled,
      ready: kuaimaiReady,
      missingFields: kuaimaiMissing,
      deviceSn: settings.kuaimaiDeviceSn,
      labelWidthMm: settings.kuaimaiLabelWidthMm,
      labelHeightMm: settings.kuaimaiLabelHeightMm,
    },
    kuaidi100Cloud: {
      ready: kuaidi100CloudReady,
      missingFields: cloudMissing,
      printerSiid: settings.printerSiid,
    },
  };
}

function formatShippingAddress(raw: unknown): { name: string; mobile: string; printAddr: string } {
  const addr = object(raw);
  const fullName = string(addr.recipientName)
    ?? string(addr.name)
    ?? string(addr.fullName)
    ?? [string(addr.firstName), string(addr.lastName)].filter(Boolean).join(' ')
    ?? '';
  const mobile = string(addr.mobile) ?? string(addr.phone) ?? string(addr.tel) ?? '';
  const direct = string(addr.printAddr);
  if (direct) return { name: fullName, mobile, printAddr: direct };
  const parts = [
    string(addr.state) ?? string(addr.province),
    string(addr.city),
    string(addr.district),
    string(addr.line1) ?? string(addr.street) ?? string(addr.address1),
    string(addr.line2) ?? string(addr.address2),
  ].filter((part): part is string => Boolean(part));
  const country = string(addr.country);
  if (country && !['CN', 'CHINA', '中国'].includes(country.toUpperCase())) parts.unshift(country);
  const hasCjk = parts.some((part) => /[\u4e00-\u9fff]/.test(part));
  return { name: fullName, mobile, printAddr: parts.join(hasCjk ? '' : ', ') };
}

function deriveOrderCargo(order: JsonObject, fallback: string | null): string {
  const items = Array.isArray(order.items) ? order.items as JsonObject[] : [];
  const names = items
    .map((item) => {
      const name = string(item.productName) ?? string(item.name);
      const qty = typeof item.quantity === 'number' && item.quantity > 1 ? `×${item.quantity}` : '';
      return name ? `${name}${qty}` : null;
    })
    .filter((entry): entry is string => Boolean(entry));
  if (names.length > 0) return names.join('、').slice(0, 64);
  return fallback ?? 'Goods';
}

function defaultBorderServiceType(kuaidicom: string, weightKg?: number): string | null {
  if (kuaidicom === 'jd') return '特惠送';
  if (kuaidicom === 'debangkuaidi' || kuaidicom === 'debangwuliu') {
    return typeof weightKg === 'number' && weightKg >= 15 ? '大件标快' : '小件标快';
  }
  if (kuaidicom === 'shunfeng') return '顺丰标快';
  if (kuaidicom === 'shunfengkuaiyun') return '顺丰卡航';
  return '标准快递';
}

/**
 * Compute a valid China time (UTC+8) 2-hour pickup window within 09:00-22:00
 * required by Kuaidi100 borderapi.do for SF Express (shunfeng).
 */
function defaultSfPickupWindow(now = new Date()): { pickupStartTime: string; pickupEndTime: string } {
  const cstMs = now.getTime() + 8 * 60 * 60 * 1000;
  const cst = new Date(cstMs);
  let year = cst.getUTCFullYear();
  let month = cst.getUTCMonth();
  let day = cst.getUTCDate();
  let startHour = cst.getUTCHours() + (cst.getUTCMinutes() > 0 ? 1 : 0);

  if (startHour < 9) {
    startHour = 9;
  } else if (startHour > 20) {
    const tomorrow = new Date(Date.UTC(year, month, day + 1));
    year = tomorrow.getUTCFullYear();
    month = tomorrow.getUTCMonth();
    day = tomorrow.getUTCDate();
    startHour = 9;
  }
  const endHour = Math.min(startHour + 2, 22);
  const pad = (n: number) => String(n).padStart(2, '0');
  const dateStr = `${year}-${pad(month + 1)}-${pad(day)}`;
  return {
    pickupStartTime: `${dateStr} ${pad(startHour)}:00`,
    pickupEndTime: `${dateStr} ${pad(endHour)}:00`,
  };
}

export function buildBorderExtraFields(kuaidicom: string, body: JsonObject, weightKg?: number): JsonObject {
  const serviceType = string(body.serviceType) ?? defaultBorderServiceType(kuaidicom, weightKg);
  const explicitStart = string(body.pickupStartTime);
  const explicitEnd = string(body.pickupEndTime);
  const sfWindow = kuaidicom === 'shunfeng' && (!explicitStart || !explicitEnd)
    ? defaultSfPickupWindow()
    : null;
  return {
    ...(serviceType ? { serviceType } : {}),
    ...(explicitStart ? { pickupStartTime: explicitStart } : sfWindow ? { pickupStartTime: sfWindow.pickupStartTime } : {}),
    ...(explicitEnd ? { pickupEndTime: explicitEnd } : sfWindow ? { pickupEndTime: sfWindow.pickupEndTime } : {}),
  };
}

async function adminPickupQuotes(request: Request, env: NativeShippingEnv, path: string): Promise<Response | null> {
  if (path !== '/admin/pickup-quotes' || request.method !== 'POST') return null;
  const administrator = await authenticateNativeAdmin(request, env);
  if (!administrator) return failure(401, 'UNAUTHORIZED', 'Administrator authentication is required');
  const stored = await getNativePluginConfig(env, 'shipping');
  if (!stored?.enabled) return failure(404, 'PLUGIN_DISABLED', 'The shipping plugin is not enabled');

  const body = object(await request.json<unknown>().catch(() => null));
  const settings = kuaidi100Settings(stored.config);
  const recAddr = string(body.recAddr) ?? string(body.recManPrintAddr) ?? '';
  const sendAddr = string(body.sendAddr) ?? string(body.sendManPrintAddr) ?? settings.senderAddress ?? '';
  if (!recAddr) return failure(400, 'REC_ADDR_REQUIRED', 'Recipient address is required');
  if (!sendAddr) return failure(400, 'SENDER_ADDR_REQUIRED', 'Sender address is not configured');

  const weightRaw = Number(body.weightKg ?? body.weight);
  const weight = Number.isFinite(weightRaw) && weightRaw > 0 ? String(weightRaw) : '1';
  const requestedPlatform = string(body.platform);
  const yunyangReady = isYunyangReady(stored.config);
  const platform: 'yunyang' | 'kuaidi100' = requestedPlatform === 'kuaidi100'
    ? 'kuaidi100'
    : requestedPlatform === 'yunyang'
      ? 'yunyang'
      : (yunyangReady ? 'yunyang' : 'kuaidi100');

  if (platform === 'yunyang') {
    try {
      const provider = await yunyang(env);
      const sendParts = parseChinaAddressParts(sendAddr);
      const recParts = parseChinaAddressParts(recAddr);
      const senderName = string(body.sendName) ?? settings.senderName ?? '发件人';
      const senderMobile = string(body.sendMobile) ?? settings.senderMobile ?? '13800138000';
      const recName = string(body.recName) ?? '收件人';
      const recMobile = string(body.recMobile) ?? '13800138001';
      const resp = await provider.checkChannels({
        channelTag: '智能',
        sender: senderName,
        senderMobile,
        senderProvince: sendParts.province,
        senderCity: sendParts.city,
        senderCounty: sendParts.county,
        senderLocation: sendParts.location,
        receiver: recName,
        receiverMobile: recMobile,
        receiveProvince: recParts.province,
        receiveCity: recParts.city,
        receiveCounty: recParts.county,
        receiveLocation: recParts.location,
        weight: Math.max(1, Math.ceil(Number.isFinite(weightRaw) && weightRaw > 0 ? weightRaw : 1)),
        packageCount: 1,
      });
      const channels = Array.isArray(resp.result) ? resp.result as JsonObject[] : [];
      const bestByCarrier = new Map<string, {
        carrierCode: string;
        kuaidicom: string;
        carrierName: string;
        available: boolean;
        price: number | null;
        originalPrice: number | null;
        firstPrice: number | null;
        overPrice: number | null;
        serviceType: string | null;
        channelId: string | null;
        channelName: string | null;
        platform: 'yunyang';
        error: string | null;
      }>();

      for (const ch of channels) {
        const tagCode = Number(ch.tagCode);
        const mapped = YUNYANG_TAG_TO_CARRIER[tagCode];
        const code = mapped?.code ?? `yy_${tagCode}`;
        const carrierName = mapped?.name ?? string(ch.tagType) ?? string(ch.channel) ?? code;
        const priceNum = Number(ch.totalFreight ?? ch.freight ?? ch.disPrice ?? ch.priceOne);
        if (!Number.isFinite(priceNum) || priceNum <= 0) continue;
        const origNum = Number(ch.originalPrice);
        const firstNum = Number(ch.discountPriceOne ?? ch.priceOne);
        const overNum = Number(ch.discountPriceMore ?? ch.priceMore);
        const existing = bestByCarrier.get(code);
        if (!existing || (existing.price !== null && priceNum < existing.price)) {
          bestByCarrier.set(code, {
            carrierCode: code,
            kuaidicom: kuaidi100CodeFor(code) ?? code,
            carrierName,
            available: true,
            price: Number(priceNum.toFixed(2)),
            originalPrice: Number.isFinite(origNum) && origNum > 0 ? Number(origNum.toFixed(2)) : null,
            firstPrice: Number.isFinite(firstNum) && firstNum > 0 ? Number(firstNum.toFixed(2)) : null,
            overPrice: Number.isFinite(overNum) && overNum > 0 ? Number(overNum.toFixed(2)) : null,
            serviceType: string(ch.channel) ?? null,
            channelId: string(ch.channelId) ?? null,
            channelName: string(ch.channel) ?? null,
            platform: 'yunyang',
            error: null,
          });
        }
      }

      const quotes = Array.from(bestByCarrier.values()).sort((a, b) => (a.price ?? 9999) - (b.price ?? 9999));
      return success({ quotes, platform: 'yunyang', sendAddr, recAddr, weight });
    } catch (error) {
      const normalized = error instanceof ShippingProviderError ? error : new ShippingProviderError('Yunyang quote query failed', 'PROVIDER_ERROR');
      return failure(502, normalized.code, normalized.message);
    }
  }

  const requestedCarriers = Array.isArray(body.carriers) && body.carriers.length > 0
    ? body.carriers.map((c) => String(c).toLowerCase()).slice(0, 10)
    : ['sf', 'jd', 'yunda', 'zto', 'yto', 'sto', 'jt', 'deppon'];

  try {
    const provider = await kuaidi100(env);
    const settled = await Promise.all(requestedCarriers.map(async (code) => {
      const matched = getCarrier(code);
      const kuaidicom = kuaidi100CodeFor(code) ?? code;
      const carrierName = matched?.nameZh ?? matched?.name ?? code;
      try {
        const defaultSvc = defaultBorderServiceType(kuaidicom, Number.isFinite(weightRaw) ? weightRaw : 1);
        const resp = await provider.queryBorderPrice({
          kuaidicom,
          sendManPrintAddr: sendAddr,
          recManPrintAddr: recAddr,
          weight,
          ...(defaultSvc ? { serviceType: defaultSvc } : {}),
        });
        const data = object(resp.data);
        const priceNum = Number(data.price ?? data.totalPrice ?? data.firstPrice);
        const firstPriceNum = Number(data.firstPrice);
        const overPriceNum = Number(data.overPrice);
        const available = Number.isFinite(priceNum) && priceNum > 0;
        return {
          carrierCode: code,
          kuaidicom,
          carrierName,
          available,
          price: available ? Number(priceNum.toFixed(2)) : null,
          firstPrice: Number.isFinite(firstPriceNum) ? Number(firstPriceNum.toFixed(2)) : null,
          overPrice: Number.isFinite(overPriceNum) ? Number(overPriceNum.toFixed(2)) : null,
          serviceType: string(data.serviceType) ?? null,
          error: available ? null : (string(resp.message) ?? '暂无报价'),
        };
      } catch (err) {
        return {
          carrierCode: code,
          kuaidicom,
          carrierName,
          available: false,
          price: null,
          firstPrice: null,
          overPrice: null,
          serviceType: null,
          error: err instanceof Error ? err.message : '查价失败',
        };
      }
    }));

    settled.sort((a, b) => {
      if (a.available && !b.available) return -1;
      if (!a.available && b.available) return 1;
      if (a.price !== null && b.price !== null) return a.price - b.price;
      return 0;
    });

    return success({ quotes: settled, sendAddr, recAddr, weight });
  } catch (error) {
    const normalized = error instanceof ShippingProviderError ? error : new ShippingProviderError('Quote query failed', 'PROVIDER_ERROR');
    return failure(502, normalized.code, normalized.message);
  }
}

async function adminManualPickupPrint(request: Request, env: NativeShippingEnv, path: string): Promise<Response | null> {
  if (path !== '/admin/pickup-print' || request.method !== 'POST') return null;
  const administrator = await authenticateNativeAdmin(request, env);
  if (!administrator) return failure(401, 'UNAUTHORIZED', 'Administrator authentication is required');
  const stored = await getNativePluginConfig(env, 'shipping');
  if (!stored?.enabled) return failure(404, 'PLUGIN_DISABLED', 'The shipping plugin is not enabled');

  const body = object(await request.json<unknown>().catch(() => null));
  const settings = kuaidi100Settings(stored.config);
  const manualRef = (string(body.reference) ?? `ADHOC-${Date.now().toString(36).toUpperCase()}`).slice(0, 32);
  const carrierRaw = string(body.carrierCode) ?? settings.defaultCarrier ?? 'sf';
  const matchedCarrier = getCarrier(carrierRaw.toLowerCase()) ?? matchCarrierByName(carrierRaw);
  const carrierCode = matchedCarrier?.code ?? carrierRaw.toLowerCase();
  const kuaidicom = string(body.kuaidicom) ?? kuaidi100CodeFor(carrierCode) ?? carrierCode;

  const recOverride = object(body.recMan);
  const recName = string(recOverride.name) ?? '';
  const recMobile = string(recOverride.mobile) ?? string(recOverride.tel) ?? '';
  const recAddr = string(recOverride.printAddr) ?? '';
  if (!recName || !recMobile || !recAddr) {
    return failure(400, 'RECIPIENT_REQUIRED', 'Recipient name, phone, and address are required');
  }
  const sendOverride = object(body.sendMan);
  const sendName = string(sendOverride.name) ?? settings.senderName ?? '';
  const sendMobile = string(sendOverride.mobile) ?? string(sendOverride.tel) ?? settings.senderMobile ?? '';
  const sendAddr = string(sendOverride.printAddr) ?? settings.senderAddress ?? '';

  const origin = new URL(request.url).origin;
  const callbackUrl = string(body.callBackUrl)
    ?? settings.callbackUrl
    ?? `${origin}/api/v1/extensions/plugin/shipping/api/admin/webhooks/kuaidi100`;
  const cargo = string(body.cargo) ?? settings.defaultCargo ?? 'Goods';
  const weightRaw = Number(body.weightKg ?? body.weight);
  const weight = Number.isFinite(weightRaw) && weightRaw > 0 ? String(weightRaw) : '1';
  const note = string(body.remark) ?? string(body.note);
  const payMode: 'online' | 'offline' = string(body.payMode) === 'offline'
    ? 'offline'
    : string(body.payMode) === 'online'
      ? 'online'
      : settings.pickupPayMode;
  const printModeRaw = string(body.printMode)?.toLowerCase();
  const printMode: 'kuaimai' | 'browser' | 'none' = printModeRaw === 'browser' || printModeRaw === 'none' || printModeRaw === 'kuaimai'
    ? printModeRaw
    : (settings.kuaimaiEnabled && settings.kuaimaiDeviceSn ? 'kuaimai' : 'browser');
  const kuaimaiSn = string(body.kuaimaiSn) ?? string(body.sn) ?? settings.kuaimaiDeviceSn;
  const requestedPlatform = string(body.platform);
  const channelId = string(body.channelId);
  const platform: 'yunyang' | 'kuaidi100' = requestedPlatform === 'kuaidi100'
    ? 'kuaidi100'
    : (requestedPlatform === 'yunyang' || Boolean(channelId) || (isYunyangReady(stored.config) && !settings.enabled))
      ? 'yunyang'
      : 'kuaidi100';

  if (platform === 'yunyang') {
    if (!sendName || !sendMobile || !sendAddr) {
      return failure(400, 'SENDER_REQUIRED', 'Sender name, phone, and address are required');
    }
    const sendParts = parseChinaAddressParts(sendAddr);
    const recParts = parseChinaAddressParts(recAddr);
    const subTag = YUNYANG_CARRIER_TO_SUBTAG[carrierCode];
    const addBillContent: JsonObject = {
      channelTag: '智能',
      ...(channelId ? { channelId } : {}),
      ...(!channelId && subTag ? { channelSubTag: subTag } : {}),
      sender: sendName,
      senderMobile: sendMobile,
      senderProvince: sendParts.province,
      senderCity: sendParts.city,
      senderCounty: sendParts.county,
      senderLocation: sendParts.location,
      receiver: recName,
      receiverMobile: recMobile,
      receiveProvince: recParts.province,
      receiveCity: recParts.city,
      receiveCounty: recParts.county,
      receiveLocation: recParts.location,
      weight: Math.max(1, Math.ceil(Number.isFinite(weightRaw) && weightRaw > 0 ? weightRaw : 1)),
      packageCount: 1,
      itemName: cargo,
      ...(note ? { billRemark: note } : {}),
      extendField1: manualRef,
    };

    try {
      const provider = await yunyang(env);
      const created = await providerCreate(env, 'yunyang', manualRef, 'pickup.order', manualRef, addBillContent, async () => {
        const resp = await provider.addBill(addBillContent);
        return {
          ...resp,
          _meta: {
            platform: 'yunyang',
            carrierCode,
            carrierName: matchedCarrier?.nameZh ? `${matchedCarrier.nameZh} (${matchedCarrier.name})` : (matchedCarrier?.name ?? carrierCode),
            recName,
            recMobile,
            recAddr,
            sendName,
            sendMobile,
            sendAddr,
            cargo,
            remark: note ?? null,
            payMode: 'online',
          },
        };
      });
      const respObj = object(created.response);
      const resData = object(respObj.result);
      const trackingNumber = string(resData.waybill) ?? string(respObj.message);
      const bulkpen = string(resData.distributeCode)
        ?? [string(resData.targetCenterName), string(resData.siteName), string(resData.slideNo)].filter(Boolean).join('-')
        ?? null;
      const carrierName = matchedCarrier?.name ?? carrierCode;
      const trackingUrl = trackingNumber ? trackingUrlFor(carrierCode, trackingNumber) : null;
      const pickupLabel = {
        orderId: manualRef,
        carrierName: matchedCarrier?.nameZh ? `${matchedCarrier.nameZh} (${carrierName})` : carrierName,
        trackingNumber: trackingNumber ?? '',
        bulkpen: bulkpen || null,
        destName: string(resData.targetCenterName),
        pkgName: string(resData.siteName),
        recipientName: recName,
        recipientMobile: recMobile,
        recipientAddress: recAddr,
        senderName: sendName,
        senderMobile: sendMobile,
        senderAddress: sendAddr,
        cargo,
        remark: note,
        payMode: 'online' as const,
      };

      let kuaimaiDispatched = false;
      let kuaimaiJobIds: string[] = [];
      let kuaimaiError: string | null = null;
      if (printMode === 'kuaimai' && kuaimaiSn && trackingNumber) {
        try {
          const dispatched = await dispatchKuaiMaiPickupLabel(env, kuaimaiSn, pickupLabel, settings);
          const kmRes = dispatched.response;
          const kmData = object(kmRes.data);
          kuaimaiJobIds = Array.isArray(kmData.jobIds) ? kmData.jobIds.map(String) : [];
          kuaimaiDispatched = true;
        } catch (err) {
          kuaimaiError = err instanceof Error ? err.message : 'KuaiMai pickup label print failed';
        }
      }

      return success({
        orderId: manualRef,
        source: 'manual',
        platform: 'yunyang',
        carrierCode,
        carrierName,
        kuaidicom,
        payMode: 'online',
        printMode,
        trackingNumber,
        trackingUrl,
        taskId: string(resData.shopbill),
        bulkpen: bulkpen || null,
        freight: Number(resData.freight) || null,
        kuaimaiSn: printMode === 'kuaimai' ? kuaimaiSn : null,
        kuaimaiDispatched,
        kuaimaiJobIds,
        kuaimaiError,
        pickupLabel,
        labelWidthMm: settings.kuaimaiLabelWidthMm,
        labelHeightMm: settings.kuaimaiLabelHeightMm,
        replayed: created.replayed,
        providerResponse: created.response,
      });
    } catch (error) {
      const normalized = error instanceof ShippingProviderError ? error : new ShippingProviderError('Yunyang pickup order failed', 'PROVIDER_ERROR');
      return failure(502, normalized.code, normalized.message);
    }
  }

  const resolvedWaybill = resolveCarrierWaybillAccount(settings, carrierCode);
  const officialTempId = string(body.tempid) ?? string(body.tempId) ?? resolvedWaybill.tempId;
  const borderCbUrl = await buildBorderCallbackUrl(origin, settings, manualRef, callbackUrl);
  const borderInput: JsonObject = {
    kuaidicom,
    recManName: recName,
    recManMobile: recMobile,
    recManPrintAddr: recAddr,
    sendManName: sendName,
    sendManMobile: sendMobile,
    sendManPrintAddr: sendAddr,
    callBackUrl: borderCbUrl,
    cargo,
    weight,
    thirdOrderId: manualRef,
    ...(officialTempId && body.returnType !== '' ? { returnType: '20', tempid: officialTempId } : {}),
    ...buildBorderExtraFields(kuaidicom, body, Number.isFinite(weightRaw) ? weightRaw : 1),
    ...(payMode === 'offline' ? { payment: 'SHIPPER' } : {}),
    ...(note ? { remark: note } : {}),
  };

  try {
    const provider = await kuaidi100(env);
    const officialLabelRequested = Boolean(borderInput.returnType === '20' && borderInput.tempid);
    const created = await providerCreate(env, 'kuaidi100', manualRef, 'pickup.order', manualRef, borderInput, async () => {
      const resp = await createBorderPickupResilient(provider, borderInput);
      const syncMedia = extractKuaidi100BorderOrderMeta(resp);
      const hasSyncMedia = Boolean(syncMedia.labelUrl || syncMedia.labelImages.length > 0);
      return {
        ...resp,
        _meta: {
          platform: 'kuaidi100',
          carrierCode,
          carrierName: matchedCarrier?.nameZh ? `${matchedCarrier.nameZh} (${matchedCarrier.name})` : (matchedCarrier?.name ?? carrierCode),
          recName,
          recMobile,
          recAddr,
          sendName,
          sendMobile,
          sendAddr,
          cargo,
          remark: note ?? null,
          payMode,
          kuaimaiPrintRequested: printMode === 'kuaimai',
          kuaimaiSn: printMode === 'kuaimai' ? (kuaimaiSn ?? null) : null,
          officialLabelPrinted: false,
          awaitingOfficialLabel: officialLabelRequested && !hasSyncMedia && printMode === 'kuaimai',
          ...(syncMedia.labelUrl ? { labelUrl: syncMedia.labelUrl } : {}),
          ...(syncMedia.labelImages.length > 0 ? { labelImages: syncMedia.labelImages } : {}),
        },
      };
    });
    const meta = extractKuaidi100BorderOrderMeta(created.response);
    const carrierName = matchedCarrier?.name ?? carrierCode;
    const trackingNumber = meta.trackingNumber;
    const trackingUrl = trackingNumber ? trackingUrlFor(carrierCode, trackingNumber) : null;
    const pickupLabel: PickupLabelData = {
      orderId: manualRef,
      carrierName: matchedCarrier?.nameZh ? `${matchedCarrier.nameZh} (${carrierName})` : carrierName,
      trackingNumber: trackingNumber ?? '',
      bulkpen: meta.bulkpen,
      destName: meta.destName,
      pkgName: meta.pkgName,
      recipientName: recName,
      recipientMobile: recMobile,
      recipientAddress: recAddr,
      senderName: sendName,
      senderMobile: sendMobile,
      senderAddress: sendAddr,
      cargo,
      remark: note,
      payMode,
      ...(meta.labelUrl ? { labelUrl: meta.labelUrl } : {}),
      ...(meta.labelImages.length > 0 ? { labelImages: meta.labelImages } : {}),
    };

    const hasSyncOfficialMedia = Boolean(meta.labelUrl || meta.labelImages.length > 0);
    const deferPrintForOfficialWebhook = officialLabelRequested && !hasSyncOfficialMedia && printMode === 'kuaimai';
    let kuaimaiDispatched = false;
    let kuaimaiJobIds: string[] = [];
    let kuaimaiError: string | null = null;
    let officialImageUsed = false;
    if (printMode === 'kuaimai' && kuaimaiSn && trackingNumber) {
      if (deferPrintForOfficialWebhook) {
        // Kuaidi100 borderapi.do sends the official carrier waybill image via kuaidi100-border
        // webhook ~2-3s after bOrder; deferring avoids printing a duplicate fallback label first.
        kuaimaiDispatched = true;
      } else {
        try {
          const dispatched = await dispatchKuaiMaiPickupLabel(env, kuaimaiSn, pickupLabel, settings);
          const kmRes = dispatched.response;
          const kmData = object(kmRes.data);
          kuaimaiJobIds = Array.isArray(kmData.jobIds) ? kmData.jobIds.map(String) : [];
          kuaimaiDispatched = true;
          officialImageUsed = dispatched.officialImageUsed;
          const respObj = object(created.response);
          const prevMeta = object(respObj._meta);
          await env.DB.prepare(
            `UPDATE native_shipping_provider_orders SET response_json = ?1, updated_at = ?2
             WHERE provider_key = 'kuaidi100' AND operation = 'pickup.order' AND merchant_reference = ?3`,
          ).bind(
            JSON.stringify({ ...respObj, _meta: { ...prevMeta, officialLabelPrinted: true, awaitingOfficialLabel: false } }),
            new Date().toISOString(),
            manualRef,
          ).run().catch(() => undefined);
        } catch (err) {
          kuaimaiError = err instanceof Error ? err.message : 'KuaiMai pickup label print failed';
        }
      }
    }

    return success({
      orderId: manualRef,
      source: 'manual',
      carrierCode,
      carrierName,
      kuaidicom,
      payMode,
      printMode,
      trackingNumber,
      trackingUrl,
      taskId: meta.taskId,
      bulkpen: meta.bulkpen,
      kuaimaiSn: printMode === 'kuaimai' ? kuaimaiSn : null,
      kuaimaiDispatched,
      awaitingOfficialLabel: deferPrintForOfficialWebhook,
      officialImageUsed,
      labelUrl: meta.labelUrl,
      kuaimaiJobIds,
      kuaimaiError,
      pickupLabel,
      labelWidthMm: settings.kuaimaiLabelWidthMm,
      labelHeightMm: settings.kuaimaiLabelHeightMm,
      replayed: created.replayed,
      providerResponse: created.response,
    });
  } catch (error) {
    const normalized = error instanceof ShippingProviderError ? error : new ShippingProviderError('Pickup order failed', 'PROVIDER_ERROR');
    return failure(502, normalized.code, normalized.message);
  }
}

type LogisticsStage =
  | 'AWAITING_PICKUP'
  | 'PICKED_UP'
  | 'IN_TRANSIT'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'EXCEPTION'
  | 'CANCELLED'
  | 'FAILED';

function logisticsStageLabel(stage: LogisticsStage): string {
  switch (stage) {
    case 'AWAITING_PICKUP': return '待揽收';
    case 'PICKED_UP': return '已揽收';
    case 'IN_TRANSIT': return '运输中';
    case 'OUT_FOR_DELIVERY': return '派送中';
    case 'DELIVERED': return '已签收';
    case 'EXCEPTION': return '物流异常';
    case 'CANCELLED': return '已撤销';
    case 'FAILED': return '下单失败';
  }
}

function mapKuaidi100QueryState(stateRaw: unknown): LogisticsStage {
  const s = String(stateRaw ?? '').trim();
  if (s === '3') return 'DELIVERED';
  if (s === '5') return 'OUT_FOR_DELIVERY';
  if (s === '1') return 'PICKED_UP';
  if (s === '0' || s === '7') return 'IN_TRANSIT';
  if (s === '2' || s === '4' || s === '6' || s === '14') return 'EXCEPTION';
  return 'AWAITING_PICKUP';
}

function resolveShipmentStage(providerState: string, savedMeta: JsonObject): LogisticsStage {
  const upper = providerState.toUpperCase();
  const savedStage = string(savedMeta.trackingStage)?.toUpperCase();
  if (upper === 'CANCELLED' || savedMeta.cancelled === true || savedStage === 'CANCELLED') {
    return 'CANCELLED';
  }
  if (upper === 'FAILED' || upper === 'UNKNOWN') return 'FAILED';
  if (
    savedStage === 'AWAITING_PICKUP'
    || savedStage === 'PICKED_UP'
    || savedStage === 'IN_TRANSIT'
    || savedStage === 'OUT_FOR_DELIVERY'
    || savedStage === 'DELIVERED'
    || savedStage === 'EXCEPTION'
  ) {
    return savedStage;
  }
  return 'AWAITING_PICKUP';
}

async function adminListShipments(request: Request, env: NativeShippingEnv, path: string): Promise<Response | null> {
  if (path !== '/admin/shipments' || request.method !== 'GET') return null;
  const administrator = await authenticateNativeAdmin(request, env);
  if (!administrator) return failure(401, 'UNAUTHORIZED', 'Administrator authentication is required');
  const stored = await getNativePluginConfig(env, 'shipping');
  if (!stored?.enabled) return failure(404, 'PLUGIN_DISABLED', 'The shipping plugin is not enabled');
  const settings = kuaidi100Settings(stored.config);

  const rows = await env.DB.prepare(
    `SELECT id, provider_key, merchant_reference, order_id, operation, state, external_order_id, tracking_number, response_json, created_at, updated_at
     FROM native_shipping_provider_orders
     WHERE provider_key IN ('kuaidi100', 'yunyang') AND operation IN ('pickup.order', 'label.order')
     ORDER BY created_at DESC
     LIMIT 50`,
  ).all<{
    id: string;
    provider_key: string;
    merchant_reference: string;
    order_id: string;
    operation: string;
    state: string;
    external_order_id: string | null;
    tracking_number: string | null;
    response_json: string | null;
    created_at: string;
    updated_at: string;
  }>();

  const rawRows = rows.results ?? [];
  const enrichOrderIds = Array.from(new Set(
    rawRows
      .filter((row) => !row.order_id.startsWith('ADHOC-'))
      .map((row) => row.order_id),
  ));

  const shipmentByOrder = new Map<string, { carrierCode: string | null; carrierName: string | null }>();
  const orderById = new Map<string, JsonObject>();
  if (enrichOrderIds.length > 0) {
    const placeholders = enrichOrderIds.map((_, idx) => `?${idx + 1}`).join(', ');
    try {
      const shipRows = await env.DB.prepare(
        `SELECT order_id, tracking_number, carrier_code, carrier_name, carrier
         FROM native_shipments
         WHERE order_id IN (${placeholders})
         ORDER BY created_at DESC`,
      ).bind(...enrichOrderIds).all<{
        order_id: string;
        tracking_number: string | null;
        carrier_code: string | null;
        carrier_name: string | null;
        carrier: string | null;
      }>();
      for (const s of shipRows.results ?? []) {
        if (!shipmentByOrder.has(s.order_id)) {
          shipmentByOrder.set(s.order_id, {
            carrierCode: s.carrier_code ?? null,
            carrierName: s.carrier_name ?? s.carrier ?? null,
          });
        }
      }
    } catch {
      // Best-effort enrichment when native_shipments is unavailable in minimal test fixtures.
    }
    try {
      const orderRows = await env.DB.prepare(
        `SELECT id, payload FROM native_order_snapshots WHERE id IN (${placeholders})`,
      ).bind(...enrichOrderIds).all<{ id: string; payload: string }>();
      for (const o of orderRows.results ?? []) {
        orderById.set(o.id, object(json(o.payload)));
      }
    } catch {
      // Best-effort enrichment.
    }
  }

  const items = rawRows.map((row) => {
    const resp = object(json(row.response_json));
    const meta = extractKuaidi100BorderOrderMeta(resp);
    const saved = object(resp._meta);
    const isManual = row.order_id.startsWith('ADHOC-');
    const trackingNumber = row.tracking_number ?? meta.trackingNumber ?? '';
    const fallbackShip = shipmentByOrder.get(row.order_id);
    const fallbackOrder = orderById.get(row.order_id);
    const fallbackRec = fallbackOrder ? formatShippingAddress(fallbackOrder.shippingAddress) : null;
    const detectedCarrier = trackingNumber ? detectCarriers(trackingNumber)[0] : undefined;
    const carrierCode = string(saved.carrierCode)
      ?? string(fallbackShip?.carrierCode)
      ?? detectedCarrier?.code
      ?? '';
    const matchedCarrier = carrierCode ? (getCarrier(carrierCode.toLowerCase()) ?? matchCarrierByName(carrierCode)) : null;
    const carrierName = string(saved.carrierName)
      ?? (matchedCarrier?.nameZh ? `${matchedCarrier.nameZh} (${matchedCarrier.name})` : matchedCarrier?.name)
      ?? string(fallbackShip?.carrierName)
      ?? (carrierCode || '未知快递');
    const recName = string(saved.recName) ?? (fallbackRec?.name || '');
    const recMobile = string(saved.recMobile) ?? (fallbackRec?.mobile || '');
    const recAddr = string(saved.recAddr) ?? (fallbackRec?.printAddr || '');
    const cargo = string(saved.cargo) ?? (fallbackOrder ? deriveOrderCargo(fallbackOrder, settings.defaultCargo) : '');
    const remark = string(saved.remark) ?? (fallbackOrder ? string(fallbackOrder.adminNote) : null);
    const labelUrl = meta.labelUrl ?? string(saved.labelUrl);
    const labelImages = meta.labelImages.length > 0
      ? meta.labelImages
      : (Array.isArray(saved.labelImages) ? saved.labelImages.map(string).filter((v): v is string => Boolean(v)) : []);
    const logisticsStage = resolveShipmentStage(row.state, saved);
    const rawEvents = Array.isArray(saved.trackingEvents) ? saved.trackingEvents : [];
    const trackingEvents = rawEvents
      .map((entry) => {
        const rec = object(entry);
        const time = string(rec.time) ?? '';
        const context = string(rec.context) ?? '';
        const location = string(rec.location);
        return context ? { time, context, ...(location ? { location } : {}) } : null;
      })
      .filter((v): v is { time: string; context: string; location?: string } => Boolean(v));
    const pickupLabel = trackingNumber ? {
      orderId: row.order_id,
      carrierName,
      trackingNumber,
      bulkpen: meta.bulkpen,
      destName: meta.destName,
      pkgName: meta.pkgName,
      recipientName: recName,
      recipientMobile: recMobile,
      recipientAddress: recAddr,
      senderName: string(saved.sendName) ?? settings.senderName ?? '',
      senderMobile: string(saved.sendMobile) ?? settings.senderMobile ?? '',
      senderAddress: string(saved.sendAddr) ?? settings.senderAddress ?? '',
      cargo: cargo || settings.defaultCargo || 'Goods',
      remark,
      payMode: string(saved.payMode) === 'online' ? 'online' : 'offline',
      ...(labelUrl ? { labelUrl } : {}),
      ...(labelImages.length > 0 ? { labelImages } : {}),
    } : null;

    return {
      id: row.id,
      providerKey: row.provider_key,
      orderId: row.order_id,
      source: isManual ? 'manual' : 'order',
      operation: row.operation,
      merchantReference: row.merchant_reference,
      state: row.state,
      logisticsStage,
      logisticsStageLabel: logisticsStageLabel(logisticsStage),
      latestEventText: string(saved.latestEventText) ?? (trackingEvents[0]?.context ?? null),
      latestEventTime: string(saved.latestEventTime) ?? (trackingEvents[0]?.time ?? null),
      lastTrackedAt: string(saved.lastTrackedAt) ?? null,
      trackingEvents,
      canCancel: logisticsStage === 'AWAITING_PICKUP' || logisticsStage === 'FAILED',
      taskId: row.external_order_id ?? meta.taskId,
      trackingNumber: trackingNumber || null,
      bulkpen: meta.bulkpen,
      carrierCode,
      carrierName,
      recipientName: recName,
      recipientMobile: recMobile,
      recipientAddress: recAddr,
      cargo,
      remark: remark ?? '',
      payMode: string(saved.payMode) ?? settings.pickupPayMode,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      pickupLabel,
    };
  });

  return success({
    items,
    labelWidthMm: settings.kuaimaiLabelWidthMm,
    labelHeightMm: settings.kuaimaiLabelHeightMm,
    kuaimaiDeviceSn: settings.kuaimaiDeviceSn,
    pickupPayMode: settings.pickupPayMode,
    yunyangEnabled: isYunyangReady(stored.config),
  });
}

async function revertOrderStatusIfNoActiveShipments(
  env: NativeShippingEnv,
  orderId: string,
  actorId: string,
  cancelMsg: string,
  now: string,
): Promise<{ orderReverted: boolean; orderStatus: string | null }> {
  if (!orderId || orderId.startsWith('ADHOC-')) {
    return { orderReverted: false, orderStatus: null };
  }
  try {
    const activeShip = await env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM native_shipments WHERE order_id = ?1 AND UPPER(COALESCE(status, '')) != 'CANCELLED'`,
    ).bind(orderId).first<{ cnt: number }>();
    if ((activeShip?.cnt ?? 0) > 0) {
      return { orderReverted: false, orderStatus: null };
    }
    const orderRow = await env.DB.prepare(
      'SELECT payload, status FROM native_order_snapshots WHERE id = ?1',
    ).bind(orderId).first<{ payload: string; status: string }>();
    if (!orderRow) return { orderReverted: false, orderStatus: null };
    const order = object(json(orderRow.payload));
    const currentStatus = (string(order.status) ?? orderRow.status ?? '').toUpperCase();
    if (currentStatus !== 'SHIPPED') {
      return { orderReverted: false, orderStatus: currentStatus || null };
    }

    let restoredStatus: string | null = null;
    try {
      const prevAudit = await env.DB.prepare(
        `SELECT from_status FROM native_order_audit
         WHERE order_id = ?1 AND action IN ('order.pickup_print_ship', 'order.cloud_print_ship', 'order.fulfill')
         ORDER BY created_at DESC LIMIT 1`,
      ).bind(orderId).first<{ from_status: string | null }>();
      const candidate = (prevAudit?.from_status ?? '').trim().toUpperCase();
      if (candidate === 'PENDING' || candidate === 'PAID' || candidate === 'PROCESSING') {
        restoredStatus = candidate;
      }
    } catch {
      // Best-effort lookup; fall back to paymentStatus below.
    }
    if (!restoredStatus) {
      const paymentStatus = (string(order.paymentStatus) ?? '').toUpperCase();
      restoredStatus = (paymentStatus === 'PAID' || paymentStatus === 'PARTIALLY_REFUNDED') ? 'PAID' : 'PENDING';
    }

    Object.assign(order, { status: restoredStatus, updatedAt: now });
    await env.DB.batch([
      env.DB.prepare('UPDATE native_order_snapshots SET status = ?1, payload = ?2, source_updated_at = ?3 WHERE id = ?4')
        .bind(restoredStatus, JSON.stringify(order), now, orderId),
      env.DB.prepare(
        `INSERT INTO native_order_audit (id, order_id, actor_id, action, from_status, to_status, payload, created_at)
         VALUES (?1, ?2, ?3, 'order.shipment_cancelled', 'SHIPPED', ?4, ?5, ?6)`,
      ).bind(
        crypto.randomUUID(),
        orderId,
        actorId,
        restoredStatus,
        JSON.stringify({ cancelMsg }),
        now,
      ),
    ]);
    return { orderReverted: true, orderStatus: restoredStatus };
  } catch {
    return { orderReverted: false, orderStatus: null };
  }
}

async function adminCancelShipment(request: Request, env: NativeShippingEnv, path: string): Promise<Response | null> {
  const match = path.match(/^\/admin\/shipments\/([^/]+)\/cancel$/);
  if (!match || request.method !== 'POST') return null;
  const administrator = await authenticateNativeAdmin(request, env);
  if (!administrator) return failure(401, 'UNAUTHORIZED', 'Administrator authentication is required');
  const stored = await getNativePluginConfig(env, 'shipping');
  if (!stored?.enabled) return failure(404, 'PLUGIN_DISABLED', 'The shipping plugin is not enabled');
  const shipmentId = decodeURIComponent(match[1]!);
  const body = object(await request.json<unknown>().catch(() => null));
  const cancelMsg = (string(body.cancelMsg) ?? '管理员手动撤销寄件').slice(0, 30);

  const row = await env.DB.prepare(
    `SELECT id, provider_key, merchant_reference, order_id, state, external_order_id, tracking_number, response_json
     FROM native_shipping_provider_orders WHERE id = ?1 OR merchant_reference = ?1 LIMIT 1`,
  ).bind(shipmentId).first<{
    id: string;
    provider_key: string;
    merchant_reference: string;
    order_id: string;
    state: string;
    external_order_id: string | null;
    tracking_number: string | null;
    response_json: string | null;
  }>();
  if (!row) return failure(404, 'SHIPMENT_NOT_FOUND', '未找到对应寄件记录');

  const resp = object(json(row.response_json));
  const dataObj = object(resp.data);
  const saved = object(resp._meta);
  if (row.state === 'CANCELLED' || saved.cancelled === true || string(saved.trackingStage)?.toUpperCase() === 'CANCELLED') {
    const healed = await revertOrderStatusIfNoActiveShipments(env, row.order_id, administrator.id, cancelMsg, new Date().toISOString());
    return success({
      id: row.id,
      state: 'CANCELLED',
      logisticsStage: 'CANCELLED',
      logisticsStageLabel: '已撤销',
      alreadyCancelled: true,
      ...healed,
    });
  }
  let providerResponse: JsonObject | null = null;

  if (row.state === 'COMPLETED') {
    try {
      if (row.provider_key === 'kuaidi100') {
        const taskId = string(dataObj.taskId) ?? row.external_order_id ?? '';
        const kdOrderId = string(dataObj.orderId) ?? row.external_order_id ?? row.merchant_reference;
        if (taskId && kdOrderId) {
          providerResponse = await (await kuaidi100(env)).cancelPickup({ taskId, orderId: kdOrderId, cancelMsg });
        }
      } else if (row.provider_key === 'yunyang') {
        const shopbill = row.external_order_id ?? string(object(resp.result).shopbill) ?? row.merchant_reference;
        if (shopbill) {
          providerResponse = await (await yunyang(env)).cancelBill({ shopbill });
        }
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : '';
      // If upstream confirms the pickup was already cancelled earlier (e.g. before local DB persisted),
      // proceed to mark the local record CANCELLED instead of failing again.
      if (!/已取消|已撤销|重复取消|already\s*cancel/i.test(msg)) {
        const normalized = error instanceof ShippingProviderError ? error : new ShippingProviderError(msg || '取消寄件失败', 'CANCEL_FAILED');
        return failure(502, normalized.code, normalized.message);
      }
      providerResponse = { alreadyCancelledUpstream: true, message: msg };
    }
  }

  const now = new Date().toISOString();
  const nextResp: JsonObject = {
    ...resp,
    _meta: {
      ...saved,
      cancelled: true,
      trackingStage: 'CANCELLED',
      cancelledAt: now,
      cancelMsg,
      awaitingOfficialLabel: false,
      ...(providerResponse ? { cancelResponse: providerResponse } : {}),
    },
  };
  // Use state='FAILED' + error_code='CANCELLED' to honor the D1 CHECK constraint
  // `state IN ('PROCESSING', 'COMPLETED', 'FAILED', 'UNKNOWN')` and allow re-shipping the same order.
  await env.DB.prepare(
    `UPDATE native_shipping_provider_orders
     SET state = 'FAILED', error_code = 'CANCELLED', error_message = ?1, response_json = ?2, updated_at = ?3
     WHERE id = ?4`,
  ).bind(cancelMsg, JSON.stringify(nextResp), now, row.id).run();

  if (!row.order_id.startsWith('ADHOC-') && row.tracking_number) {
    try {
      await env.DB.prepare(
        `UPDATE native_shipments SET status = 'CANCELLED', updated_at = ?1 WHERE order_id = ?2 AND tracking_number = ?3`,
      ).bind(now, row.order_id, row.tracking_number).run();
    } catch {
      // Best-effort sync.
    }
  }

  const orderRollback = await revertOrderStatusIfNoActiveShipments(env, row.order_id, administrator.id, cancelMsg, now);

  return success({
    id: row.id,
    state: 'CANCELLED',
    logisticsStage: 'CANCELLED',
    logisticsStageLabel: '已撤销',
    ...orderRollback,
    providerResponse,
  });
}

interface ProviderShipmentTrackRow {
  id: string;
  provider_key: string;
  merchant_reference: string;
  order_id: string;
  state: string;
  external_order_id: string | null;
  tracking_number: string | null;
  response_json: string | null;
}

function logisticsStageToShipmentStatus(stage: LogisticsStage): string {
  switch (stage) {
    case 'DELIVERED': return 'DELIVERED';
    case 'OUT_FOR_DELIVERY': return 'OUT_FOR_DELIVERY';
    case 'IN_TRANSIT': return 'IN_TRANSIT';
    case 'EXCEPTION': return 'EXCEPTION';
    case 'CANCELLED': return 'CANCELLED';
    case 'AWAITING_PICKUP':
    case 'PICKED_UP':
    case 'FAILED':
    default:
      return 'SHIPPED';
  }
}

async function refreshShipmentTrackingRow(
  env: NativeShippingEnv,
  row: ProviderShipmentTrackRow,
  provider: Kuaidi100NativeProvider,
): Promise<{
  id: string;
  trackingNumber: string;
  logisticsStage: LogisticsStage;
  logisticsStageLabel: string;
  latestEventText: string;
  latestEventTime: string | null;
  events: Array<{ time: string; context: string; location?: string }>;
  lastTrackedAt: string;
}> {
  const resp = object(json(row.response_json));
  const meta = extractKuaidi100BorderOrderMeta(resp);
  const saved = object(resp._meta);
  const trackingNumber = row.tracking_number ?? meta.trackingNumber ?? '';
  if (!trackingNumber) {
    throw new ShippingProviderError('该记录尚无运单号，无法查询轨迹', 'NO_TRACKING_NUMBER');
  }
  if (row.state === 'CANCELLED') {
    const now = new Date().toISOString();
    return {
      id: row.id,
      trackingNumber,
      logisticsStage: 'CANCELLED',
      logisticsStageLabel: '已撤销',
      latestEventText: '寄件订单已撤销',
      latestEventTime: string(saved.cancelledAt),
      events: [],
      lastTrackedAt: now,
    };
  }

  let carrierCode = string(saved.carrierCode) ?? '';
  let recMobileRaw = string(saved.recMobile) ?? '';
  if ((!carrierCode || !recMobileRaw) && !row.order_id.startsWith('ADHOC-')) {
    if (!carrierCode) {
      try {
        const shipRow = await env.DB.prepare(
          'SELECT carrier_code FROM native_shipments WHERE order_id = ?1 ORDER BY created_at DESC LIMIT 1',
        ).bind(row.order_id).first<{ carrier_code: string | null }>();
        carrierCode = string(shipRow?.carrier_code) ?? '';
      } catch {
        // Best-effort.
      }
    }
    if (!recMobileRaw) {
      try {
        const orderRow = await env.DB.prepare(
          'SELECT payload FROM native_order_snapshots WHERE id = ?1',
        ).bind(row.order_id).first<{ payload: string }>();
        if (orderRow) {
          recMobileRaw = formatShippingAddress(object(json(orderRow.payload)).shippingAddress).mobile;
        }
      } catch {
        // Best-effort.
      }
    }
  }
  if (!carrierCode) {
    carrierCode = detectCarriers(trackingNumber)[0]?.code ?? 'yunda';
  }
  const kuaidicom = kuaidi100CodeFor(carrierCode) ?? carrierCode;
  const recMobile = recMobileRaw.replace(/\D/g, '');
  let stage: LogisticsStage = 'AWAITING_PICKUP';
  let events: Array<{ time: string; context: string; location?: string }> = [];
  let latestEventText = '快递员尚未揽收，暂无最新轨迹';
  let latestEventTime: string | null = null;

  try {
    const queryRes = await provider.query({
      com: kuaidicom,
      num: trackingNumber,
      ...(recMobile.length >= 4 ? { phone: recMobile.slice(-4) } : {}),
    });
    const rawList = Array.isArray(queryRes.data) ? queryRes.data : [];
    events = rawList
      .map((entry) => {
        const rec = object(entry);
        const time = string(rec.ftime) ?? string(rec.time) ?? '';
        const context = string(rec.context) ?? '';
        const location = string(rec.location);
        return context ? { time, context, ...(location ? { location } : {}) } : null;
      })
      .filter((v): v is { time: string; context: string; location?: string } => Boolean(v));
    if (events.length > 0) {
      stage = mapKuaidi100QueryState(queryRes.state);
      if (stage === 'AWAITING_PICKUP') stage = 'IN_TRANSIT';
      latestEventText = events[0]!.context;
      latestEventTime = events[0]!.time || null;
    } else if (string(queryRes.state)) {
      stage = mapKuaidi100QueryState(queryRes.state);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : '';
    if (!/查询?无结果|无轨迹|暂无|未查到|不存在|隔段时间再查|no\s*result/i.test(msg)) {
      throw error instanceof ShippingProviderError
        ? error
        : new ShippingProviderError(msg || '查询物流轨迹失败', 'TRACK_FAILED');
    }
    latestEventText = '快递员尚未揽收扫描，暂无物流轨迹';
  }

  const now = new Date().toISOString();
  const nextResp: JsonObject = {
    ...resp,
    _meta: {
      ...saved,
      trackingStage: stage,
      latestEventText,
      latestEventTime,
      trackingEvents: events.slice(0, 30),
      lastTrackedAt: now,
    },
  };
  await env.DB.prepare(
    `UPDATE native_shipping_provider_orders SET response_json = ?1, updated_at = ?2 WHERE id = ?3`,
  ).bind(JSON.stringify(nextResp), now, row.id).run();

  if (!row.order_id.startsWith('ADHOC-') && events.length > 0) {
    try {
      const matchedCarrier = getCarrier(carrierCode.toLowerCase()) ?? matchCarrierByName(carrierCode);
      const shipmentStatus = logisticsStageToShipmentStatus(stage);
      await upsertSupplierShipment(env.DB, {
        orderId: row.order_id,
        carrierCode,
        carrierName: matchedCarrier?.name ?? carrierCode,
        trackingNumber,
        trackingUrl: trackingUrlFor(carrierCode, trackingNumber),
        status: shipmentStatus,
        lastCheckedAt: now,
        events: events.slice(0, 30).map((ev) => ({
          status: shipmentStatus,
          description: ev.context,
          occurredAt: ev.time || now,
        })),
      });
    } catch {
      // Best-effort sync to native_shipments.
    }
  }

  return {
    id: row.id,
    trackingNumber,
    logisticsStage: stage,
    logisticsStageLabel: logisticsStageLabel(stage),
    latestEventText,
    latestEventTime,
    events,
    lastTrackedAt: now,
  };
}

const DOMESTIC_TRACK_MIN_INTERVAL_MS = 10 * 60_000;
const DOMESTIC_TRACK_MAX_PER_TICK = 6;
const DOMESTIC_TRACK_LOOKBACK_MS = 30 * 24 * 60 * 60_000;

export async function processNativeDomesticShipmentTracking(env: NativeShippingEnv): Promise<{
  checked: number;
  updated: number;
  failed: number;
  skipped?: boolean;
}> {
  const stored = await getNativePluginConfig(env, 'shipping').catch(() => null);
  if (!stored?.enabled) return { checked: 0, updated: 0, failed: 0, skipped: true };
  const settings = kuaidi100Settings(stored.config);
  if (!settings.enabled || !settings.key || !settings.customer) {
    return { checked: 0, updated: 0, failed: 0, skipped: true };
  }

  const sinceIso = new Date(Date.now() - DOMESTIC_TRACK_LOOKBACK_MS).toISOString();
  const rows = await env.DB.prepare(
    `SELECT id, provider_key, merchant_reference, order_id, state, external_order_id, tracking_number, response_json, created_at
     FROM native_shipping_provider_orders
     WHERE provider_key IN ('kuaidi100', 'yunyang')
       AND operation IN ('pickup.order', 'label.order')
       AND state = 'COMPLETED'
       AND tracking_number IS NOT NULL
       AND tracking_number != ''
       AND created_at >= ?1
     ORDER BY created_at DESC
     LIMIT 30`,
  ).bind(sinceIso).all<ProviderShipmentTrackRow & { created_at?: string }>();

  const nowMs = Date.now();
  const staleRows: ProviderShipmentTrackRow[] = [];
  for (const row of rows.results ?? []) {
    const resp = object(json(row.response_json));
    const saved = object(resp._meta);
    const stage = resolveShipmentStage(row.state, saved);
    if (stage === 'DELIVERED' || stage === 'CANCELLED') continue;

    // Fallback safety net: if an order deferred printing for an async official waybill image
    // and Kuaidi100 has not delivered the callback after 90s, print the built-in 76x130 label once.
    const createdMs = row.created_at ? Date.parse(row.created_at) : 0;
    const targetSn = string(saved.kuaimaiSn) ?? settings.kuaimaiDeviceSn;
    if (
      saved.awaitingOfficialLabel === true
      && saved.kuaimaiPrintRequested === true
      && saved.officialLabelPrinted !== true
      && settings.kuaimaiEnabled
      && targetSn
      && row.tracking_number
      && Number.isFinite(createdMs)
      && createdMs > 0
      && nowMs - createdMs >= 90_000
    ) {
      try {
        const meta = extractKuaidi100BorderOrderMeta(resp);
        await dispatchKuaiMaiPickupLabel(env, targetSn, {
          orderId: row.order_id,
          carrierName: string(saved.carrierName) ?? 'Express',
          trackingNumber: row.tracking_number,
          bulkpen: meta.bulkpen,
          destName: meta.destName,
          pkgName: meta.pkgName,
          recipientName: string(saved.recName) ?? '',
          recipientMobile: string(saved.recMobile) ?? '',
          recipientAddress: string(saved.recAddr) ?? '',
          senderName: string(saved.sendName) ?? settings.senderName ?? '',
          senderMobile: string(saved.sendMobile) ?? settings.senderMobile ?? '',
          senderAddress: string(saved.sendAddr) ?? settings.senderAddress ?? '',
          cargo: string(saved.cargo) ?? settings.defaultCargo ?? 'Goods',
          remark: string(saved.remark),
          payMode: string(saved.payMode) === 'offline' ? 'offline' : 'online',
          ...(meta.labelUrl ? { labelUrl: meta.labelUrl } : {}),
        }, settings);
        const syncedNow = new Date().toISOString();
        const patched = { ...resp, _meta: { ...saved, officialLabelPrinted: true, awaitingOfficialLabel: false } };
        await env.DB.prepare(
          `UPDATE native_shipping_provider_orders SET response_json = ?1, updated_at = ?2 WHERE id = ?3`,
        ).bind(JSON.stringify(patched), syncedNow, row.id).run();
        row.response_json = JSON.stringify(patched);
      } catch {
        // Retry on next cron tick if printer is temporarily busy.
      }
    }

    const lastTracked = string(saved.lastTrackedAt);
    const lastMs = lastTracked ? Date.parse(lastTracked) : 0;
    if (Number.isFinite(lastMs) && lastMs > 0 && nowMs - lastMs < DOMESTIC_TRACK_MIN_INTERVAL_MS) {
      continue;
    }
    staleRows.push(row);
    if (staleRows.length >= DOMESTIC_TRACK_MAX_PER_TICK) break;
  }

  if (staleRows.length === 0) {
    return { checked: 0, updated: 0, failed: 0 };
  }

  const provider = await kuaidi100(env);
  let updated = 0;
  let failed = 0;
  for (const row of staleRows) {
    try {
      await refreshShipmentTrackingRow(env, row, provider);
      updated += 1;
    } catch {
      failed += 1;
    }
  }
  return { checked: staleRows.length, updated, failed };
}

async function adminTrackShipment(request: Request, env: NativeShippingEnv, path: string): Promise<Response | null> {
  const match = path.match(/^\/admin\/shipments\/([^/]+)\/track$/);
  if (!match || request.method !== 'POST') return null;
  const administrator = await authenticateNativeAdmin(request, env);
  if (!administrator) return failure(401, 'UNAUTHORIZED', 'Administrator authentication is required');
  const stored = await getNativePluginConfig(env, 'shipping');
  if (!stored?.enabled) return failure(404, 'PLUGIN_DISABLED', 'The shipping plugin is not enabled');
  const shipmentId = decodeURIComponent(match[1]!);

  const row = await env.DB.prepare(
    `SELECT id, provider_key, merchant_reference, order_id, state, external_order_id, tracking_number, response_json
     FROM native_shipping_provider_orders WHERE id = ?1 OR merchant_reference = ?1 LIMIT 1`,
  ).bind(shipmentId).first<ProviderShipmentTrackRow>();
  if (!row) return failure(404, 'SHIPMENT_NOT_FOUND', '未找到对应寄件记录');

  try {
    const provider = await kuaidi100(env);
    const result = await refreshShipmentTrackingRow(env, row, provider);
    return success(result);
  } catch (error) {
    if (error instanceof ShippingProviderError && error.code === 'NO_TRACKING_NUMBER') {
      return failure(400, error.code, error.message);
    }
    const normalized = error instanceof ShippingProviderError
      ? error
      : new ShippingProviderError(error instanceof Error ? error.message : '查询物流轨迹失败', 'TRACK_FAILED');
    return failure(502, normalized.code, normalized.message);
  }
}

async function adminOrderPickupPrint(request: Request, env: NativeShippingEnv, path: string): Promise<Response | null> {
  const match = path.match(/^\/admin\/orders\/([^/]+)\/pickup-print$/);
  if (!match || request.method !== 'POST') return null;
  const administrator = await authenticateNativeAdmin(request, env);
  if (!administrator) return failure(401, 'UNAUTHORIZED', 'Administrator authentication is required');
  const stored = await getNativePluginConfig(env, 'shipping');
  if (!stored?.enabled) return failure(404, 'PLUGIN_DISABLED', 'The shipping plugin is not enabled');
  const orderId = decodeURIComponent(match[1]!);

  const orderRow = await env.DB.prepare(
    'SELECT payload, user_id, status FROM native_order_snapshots WHERE id = ?1',
  ).bind(orderId).first<{ payload: string; user_id: string; status: string }>();
  if (!orderRow) return failure(404, 'ORDER_NOT_FOUND', 'Order not found');
  const order = object(json(orderRow.payload));
  const fromStatus = string(order.status) ?? orderRow.status;
  if (fromStatus === 'CANCELLED') {
    return failure(409, 'ORDER_CANCELLED', 'Cancelled orders cannot be shipped via pickup');
  }
  const items = Array.isArray(order.items) ? order.items as JsonObject[] : [];
  if (items.some((item) => typeof item.productId === 'string' && item.productId.startsWith('boss-'))) {
    return failure(409, 'ESIM_NO_LABEL', 'eSIM orders do not require a physical carrier pickup');
  }

  const body = object(await request.json<unknown>().catch(() => null));
  const settings = kuaidi100Settings(stored.config);
  const carrierRaw = string(body.carrierCode) ?? settings.defaultCarrier ?? 'sf';
  const matchedCarrier = getCarrier(carrierRaw.toLowerCase()) ?? matchCarrierByName(carrierRaw);
  const carrierCode = matchedCarrier?.code ?? carrierRaw.toLowerCase();
  const kuaidicom = string(body.kuaidicom) ?? kuaidi100CodeFor(carrierCode) ?? carrierCode;

  const derivedRec = formatShippingAddress(order.shippingAddress);
  const normalizeMobile = (raw: string | null | undefined): string => {
    const cleaned = (raw ?? '').trim().replace(/[\s\-()]/g, '');
    return cleaned.replace(/^\+?86(?=1[3-9]\d{9}$)/, '');
  };
  const recOverride = object(body.recMan);
  const recName = string(recOverride.name) ?? derivedRec.name;
  const recMobile = normalizeMobile(string(recOverride.mobile) ?? string(recOverride.tel) ?? derivedRec.mobile);
  const recAddr = string(recOverride.printAddr) ?? derivedRec.printAddr;
  const sendOverride = object(body.sendMan);
  const sendName = string(sendOverride.name) ?? settings.senderName ?? '';
  const sendMobile = normalizeMobile(string(sendOverride.mobile) ?? string(sendOverride.tel) ?? settings.senderMobile ?? '');
  const sendAddr = string(sendOverride.printAddr) ?? settings.senderAddress ?? '';

  const origin = new URL(request.url).origin;
  const callbackUrl = string(body.callBackUrl)
    ?? settings.callbackUrl
    ?? `${origin}/api/v1/extensions/plugin/shipping/api/admin/webhooks/kuaidi100`;
  const cargo = string(body.cargo) ?? deriveOrderCargo(order, settings.defaultCargo);
  const weightRaw = Number(body.weightKg ?? body.weight);
  const weight = Number.isFinite(weightRaw) && weightRaw > 0 ? String(weightRaw) : '1';
  const note = string(body.remark) ?? string(body.note);
  const payMode: 'online' | 'offline' = string(body.payMode) === 'offline'
    ? 'offline'
    : string(body.payMode) === 'online'
      ? 'online'
      : settings.pickupPayMode;
  const printModeRaw = string(body.printMode)?.toLowerCase();
  const printMode: 'kuaimai' | 'browser' | 'none' = printModeRaw === 'browser' || printModeRaw === 'none' || printModeRaw === 'kuaimai'
    ? printModeRaw
    : (settings.kuaimaiEnabled && settings.kuaimaiDeviceSn ? 'kuaimai' : 'browser');
  const kuaimaiSn = string(body.kuaimaiSn) ?? string(body.sn) ?? settings.kuaimaiDeviceSn;
  const isReshipOrder = ['SHIPPED', 'DELIVERED', 'COMPLETED'].includes(fromStatus.toUpperCase());
  const defaultRef = isReshipOrder
    ? `bo_${orderId.slice(-16)}_${Date.now().toString(36)}`
    : `bo_${orderId}`;
  const reference = (string(body.reference) ?? defaultRef).slice(0, 32);
  const requestedPlatform = string(body.platform);
  const channelId = string(body.channelId);
  const platform: 'yunyang' | 'kuaidi100' = requestedPlatform === 'kuaidi100'
    ? 'kuaidi100'
    : (requestedPlatform === 'yunyang' || Boolean(channelId) || (isYunyangReady(stored.config) && !settings.enabled))
      ? 'yunyang'
      : 'kuaidi100';

  const completeAutoShip = async (args: {
    carrierName: string;
    trackingNumber: string | null;
    trackingUrl: string | null;
    taskId: string | null;
    bulkpen: string | null;
    kuaimaiJobIds: string[];
    replayed: boolean;
    providerTag: string;
    effectivePayMode: 'online' | 'offline';
  }): Promise<{ shipped: boolean; trackingSubscribed: boolean }> => {
    if (body.autoShip === false || !args.trackingNumber) {
      return { shipped: false, trackingSubscribed: false };
    }
    const shipmentId = await upsertSupplierShipment(env.DB, {
      orderId,
      carrierName: args.carrierName,
      carrierCode,
      trackingNumber: args.trackingNumber,
      trackingUrl: args.trackingUrl,
      status: 'SHIPPED',
    });
    const now = new Date().toISOString();
    Object.assign(order, { status: 'SHIPPED', updatedAt: now });
    if (note) order.adminNote = note;
    await env.DB.batch([
      env.DB.prepare('UPDATE native_order_snapshots SET status = ?1, payload = ?2, source_updated_at = ?3 WHERE id = ?4')
        .bind('SHIPPED', JSON.stringify(order), now, orderId),
      env.DB.prepare(
        `INSERT INTO native_order_audit (id, order_id, actor_id, action, from_status, to_status, payload, created_at)
         VALUES (?1, ?2, ?3, 'order.pickup_print_ship', ?4, 'SHIPPED', ?5, ?6)`,
      ).bind(
        crypto.randomUUID(), orderId, administrator.id, fromStatus,
        JSON.stringify({
          platform,
          carrierCode,
          carrierName: args.carrierName,
          kuaidicom,
          payMode: args.effectivePayMode,
          printMode,
          trackingNumber: args.trackingNumber,
          taskId: args.taskId,
          bulkpen: args.bulkpen,
          kuaimaiSn: printMode === 'kuaimai' ? kuaimaiSn : null,
          kuaimaiJobIds: args.kuaimaiJobIds,
          note,
          replayed: args.replayed,
        }),
        now,
      ),
      env.DB.prepare(
        `INSERT INTO native_bokmoo_notifications (id, user_id, type, title, body, metadata_json, created_at)
         VALUES (?1, ?2, 'order', ?3, ?4, ?5, ?6)`,
      ).bind(
        crypto.randomUUID(), orderRow.user_id, 'Order shipped',
        `Order ${orderId} has shipped via ${args.carrierName}. Tracking: ${args.trackingNumber}${args.trackingUrl ? ` (${args.trackingUrl})` : ''}`,
        JSON.stringify({ orderId, trackingNumber: args.trackingNumber, carrier: args.carrierName, scope: 'domestic', provider: args.providerTag, taskId: args.taskId }),
        now,
      ),
    ]);
    let trackingSubscribed = false;
    if (shipmentId) {
      try {
        const { enqueueShipmentEmail } = await import('./mail-outbox');
        await enqueueShipmentEmail(env as never, { orderId, shipmentId, status: 'SHIPPED', carrier: args.carrierName, trackingNumber: args.trackingNumber, trackingUrl: args.trackingUrl });
      } catch {
        // Best-effort.
      }
    }
    try {
      const sub = await subscribeKuaidi100Tracking(env, orderId, carrierCode, args.trackingNumber);
      trackingSubscribed = sub.subscribed;
    } catch {
      // Best-effort.
    }
    return { shipped: true, trackingSubscribed };
  };

  if (platform === 'yunyang') {
    if (!sendName || !sendMobile || !sendAddr) {
      return failure(400, 'SENDER_REQUIRED', 'Sender name, phone, and address are required');
    }
    const sendParts = parseChinaAddressParts(sendAddr);
    const recParts = parseChinaAddressParts(recAddr);
    const subTag = YUNYANG_CARRIER_TO_SUBTAG[carrierCode];
    const addBillContent: JsonObject = {
      channelTag: '智能',
      ...(channelId ? { channelId } : {}),
      ...(!channelId && subTag ? { channelSubTag: subTag } : {}),
      sender: sendName,
      senderMobile: sendMobile,
      senderProvince: sendParts.province,
      senderCity: sendParts.city,
      senderCounty: sendParts.county,
      senderLocation: sendParts.location,
      receiver: recName,
      receiverMobile: recMobile,
      receiveProvince: recParts.province,
      receiveCity: recParts.city,
      receiveCounty: recParts.county,
      receiveLocation: recParts.location,
      weight: Math.max(1, Math.ceil(Number.isFinite(weightRaw) && weightRaw > 0 ? weightRaw : 1)),
      packageCount: 1,
      itemName: cargo,
      ...(note ? { billRemark: note } : {}),
      extendField1: reference,
    };

    try {
      const provider = await yunyang(env);
      const created = await providerCreate(env, 'yunyang', reference, 'pickup.order', orderId, addBillContent, async () => {
        const resp = await provider.addBill(addBillContent);
        return {
          ...resp,
          _meta: {
            platform: 'yunyang',
            carrierCode,
            carrierName: matchedCarrier?.nameZh ? `${matchedCarrier.nameZh} (${matchedCarrier.name})` : (matchedCarrier?.name ?? carrierCode),
            recName,
            recMobile,
            recAddr,
            sendName,
            sendMobile,
            sendAddr,
            cargo,
            remark: note ?? null,
            payMode: 'online',
          },
        };
      });
      const respObj = object(created.response);
      const resData = object(respObj.result);
      const trackingNumber = string(resData.waybill) ?? string(respObj.message);
      const taskId = string(resData.shopbill);
      const bulkpen = string(resData.distributeCode)
        ?? [string(resData.targetCenterName), string(resData.siteName), string(resData.slideNo)].filter(Boolean).join('-')
        ?? null;
      const carrierName = matchedCarrier?.name ?? carrierCode;
      const trackingUrl = trackingNumber ? trackingUrlFor(carrierCode, trackingNumber) : null;
      const pickupLabel: PickupLabelData = {
        orderId,
        carrierName: matchedCarrier?.nameZh ? `${matchedCarrier.nameZh} (${carrierName})` : carrierName,
        trackingNumber: trackingNumber ?? '',
        bulkpen: bulkpen || null,
        destName: string(resData.targetCenterName),
        pkgName: string(resData.siteName),
        recipientName: recName,
        recipientMobile: recMobile,
        recipientAddress: recAddr,
        senderName: sendName,
        senderMobile: sendMobile,
        senderAddress: sendAddr,
        cargo,
        remark: note,
        payMode: 'online',
      };

      let kuaimaiDispatched = false;
      let kuaimaiJobIds: string[] = [];
      let kuaimaiError: string | null = null;
      let officialImageUsed = false;
      if (printMode === 'kuaimai' && kuaimaiSn && trackingNumber) {
        try {
          const dispatched = await dispatchKuaiMaiPickupLabel(env, kuaimaiSn, pickupLabel, settings);
          const kmResp = dispatched.response;
          const kmData = object(kmResp.data);
          kuaimaiJobIds = Array.isArray(kmData.jobIds)
            ? kmData.jobIds.map(string).filter((v): v is string => Boolean(v))
            : [];
          kuaimaiDispatched = true;
          officialImageUsed = dispatched.officialImageUsed;
        } catch (err) {
          kuaimaiError = err instanceof Error ? err.message : 'KuaiMai pickup label print failed';
        }
      }

      const { shipped, trackingSubscribed } = await completeAutoShip({
        carrierName,
        trackingNumber,
        trackingUrl,
        taskId,
        bulkpen: bulkpen || null,
        kuaimaiJobIds,
        replayed: created.replayed,
        providerTag: 'yunyang_pickup',
        effectivePayMode: 'online',
      });

      return success({
        orderId,
        platform: 'yunyang',
        carrierCode,
        carrierName,
        kuaidicom,
        payMode: 'online',
        printMode,
        trackingNumber,
        trackingUrl,
        taskId,
        bulkpen: bulkpen || null,
        freight: Number(resData.freight) || null,
        kuaimaiSn: printMode === 'kuaimai' ? kuaimaiSn : null,
        kuaimaiDispatched,
        officialImageUsed,
        kuaimaiJobIds,
        kuaimaiError,
        pickupLabel,
        labelWidthMm: settings.kuaimaiLabelWidthMm,
        labelHeightMm: settings.kuaimaiLabelHeightMm,
        shipped,
        replayed: created.replayed,
        trackingSubscribed,
        providerResponse: created.response,
      });
    } catch (error) {
      return providerFailure(error);
    }
  }

  const resolvedWaybill = resolveCarrierWaybillAccount(settings, carrierCode);
  const officialTempId = string(body.tempid) ?? string(body.tempId) ?? resolvedWaybill.tempId;
  const borderCbUrl = await buildBorderCallbackUrl(origin, settings, reference, callbackUrl);
  const borderInput: JsonObject = {
    kuaidicom,
    recManName: recName,
    recManMobile: recMobile,
    recManPrintAddr: recAddr,
    sendManName: sendName,
    sendManMobile: sendMobile,
    sendManPrintAddr: sendAddr,
    callBackUrl: borderCbUrl,
    cargo,
    weight,
    thirdOrderId: reference,
    ...(officialTempId && body.returnType !== '' ? { returnType: '20', tempid: officialTempId } : {}),
    ...buildBorderExtraFields(kuaidicom, body, Number.isFinite(weightRaw) ? weightRaw : 1),
    ...(payMode === 'offline' ? { payment: 'SHIPPER' } : {}),
    ...(note ? { remark: note } : {}),
  };

  try {
    const provider = await kuaidi100(env);
    const officialLabelRequested = Boolean(borderInput.returnType === '20' && borderInput.tempid);
    const created = await providerCreate(env, 'kuaidi100', reference, 'pickup.order', orderId, borderInput, async () => {
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, 750));
        try {
          const resp = await createBorderPickupResilient(provider, borderInput);
          const syncMedia = extractKuaidi100BorderOrderMeta(resp);
          const hasSyncMedia = Boolean(syncMedia.labelUrl || syncMedia.labelImages.length > 0);
          return {
            ...resp,
            _meta: {
              platform: 'kuaidi100',
              carrierCode,
              carrierName: matchedCarrier?.nameZh ? `${matchedCarrier.nameZh} (${matchedCarrier.name})` : (matchedCarrier?.name ?? carrierCode),
              recName,
              recMobile,
              recAddr,
              sendName,
              sendMobile,
              sendAddr,
              cargo,
              remark: note ?? null,
              payMode,
              kuaimaiPrintRequested: printMode === 'kuaimai',
              kuaimaiSn: printMode === 'kuaimai' ? (kuaimaiSn ?? null) : null,
              officialLabelPrinted: false,
              awaitingOfficialLabel: officialLabelRequested && !hasSyncMedia && printMode === 'kuaimai',
              ...(syncMedia.labelUrl ? { labelUrl: syncMedia.labelUrl } : {}),
              ...(syncMedia.labelImages.length > 0 ? { labelImages: syncMedia.labelImages } : {}),
            },
          };
        } catch (error) {
          if (!(error instanceof ShippingProviderError) || !error.retryable || attempt === 2) throw error;
        }
      }
      throw new ShippingProviderError('Kuaidi100 pickup order failed', 'PROVIDER_ERROR');
    });
    const meta = extractKuaidi100BorderOrderMeta(created.response);
    const trackingNumber = meta.trackingNumber;
    const carrierName = matchedCarrier?.name ?? carrierCode;
    const trackingUrl = trackingNumber ? trackingUrlFor(carrierCode, trackingNumber) : null;
    const pickupLabel: PickupLabelData = {
      orderId,
      carrierName: matchedCarrier?.nameZh ? `${matchedCarrier.nameZh} (${carrierName})` : carrierName,
      trackingNumber: trackingNumber ?? '',
      bulkpen: meta.bulkpen,
      destName: meta.destName,
      pkgName: meta.pkgName,
      recipientName: recName,
      recipientMobile: recMobile,
      recipientAddress: recAddr,
      senderName: sendName,
      senderMobile: sendMobile,
      senderAddress: sendAddr,
      cargo,
      remark: note,
      payMode,
      ...(meta.labelUrl ? { labelUrl: meta.labelUrl } : {}),
      ...(meta.labelImages.length > 0 ? { labelImages: meta.labelImages } : {}),
    };

    const hasSyncOfficialMedia = Boolean(meta.labelUrl || meta.labelImages.length > 0);
    const deferPrintForOfficialWebhook = officialLabelRequested && !hasSyncOfficialMedia && printMode === 'kuaimai';
    let kuaimaiDispatched = false;
    let kuaimaiJobIds: string[] = [];
    let kuaimaiError: string | null = null;
    let officialImageUsed = false;
    if (printMode === 'kuaimai' && kuaimaiSn && trackingNumber) {
      if (deferPrintForOfficialWebhook) {
        // Kuaidi100 delivers official carrier waybill image ~2-3s later via kuaidi100-border webhook;
        // deferring prevents double-printing a fallback XML copy before the official label arrives.
        kuaimaiDispatched = true;
      } else {
        try {
          const dispatched = await dispatchKuaiMaiPickupLabel(env, kuaimaiSn, pickupLabel, settings);
          const kmResp = dispatched.response;
          const kmData = object(kmResp.data);
          kuaimaiJobIds = Array.isArray(kmData.jobIds)
            ? kmData.jobIds.map(string).filter((v): v is string => Boolean(v))
            : [];
          kuaimaiDispatched = true;
          officialImageUsed = dispatched.officialImageUsed;
          const respObj = object(created.response);
          const prevMeta = object(respObj._meta);
          await env.DB.prepare(
            `UPDATE native_shipping_provider_orders SET response_json = ?1, updated_at = ?2
             WHERE provider_key = 'kuaidi100' AND operation = 'pickup.order' AND merchant_reference = ?3`,
          ).bind(
            JSON.stringify({ ...respObj, _meta: { ...prevMeta, officialLabelPrinted: true, awaitingOfficialLabel: false } }),
            new Date().toISOString(),
            reference,
          ).run().catch(() => undefined);
        } catch (err) {
          kuaimaiError = err instanceof Error ? err.message : 'KuaiMai pickup label print failed';
        }
      }
    }

    const { shipped, trackingSubscribed } = await completeAutoShip({
      carrierName,
      trackingNumber,
      trackingUrl,
      taskId: meta.taskId,
      bulkpen: meta.bulkpen,
      kuaimaiJobIds,
      replayed: created.replayed,
      providerTag: 'kuaidi100_pickup',
      effectivePayMode: payMode,
    });

    return success({
      orderId,
      platform: 'kuaidi100',
      carrierCode,
      carrierName,
      kuaidicom,
      payMode,
      printMode,
      trackingNumber,
      trackingUrl,
      taskId: meta.taskId,
      bulkpen: meta.bulkpen,
      kuaimaiSn: printMode === 'kuaimai' ? kuaimaiSn : null,
      kuaimaiDispatched,
      officialImageUsed,
      labelUrl: meta.labelUrl,
      kuaimaiJobIds,
      kuaimaiError,
      pickupLabel,
      labelWidthMm: settings.kuaimaiLabelWidthMm,
      labelHeightMm: settings.kuaimaiLabelHeightMm,
      shipped,
      replayed: created.replayed,
      trackingSubscribed,
      providerResponse: created.response,
    });
  } catch (error) {
    return providerFailure(error);
  }
}

async function adminOrderCloudPrint(request: Request, env: NativeShippingEnv, path: string): Promise<Response | null> {
  const match = path.match(/^\/admin\/orders\/([^/]+)\/cloud-print$/);
  if (!match) return null;
  if (request.method !== 'GET' && request.method !== 'POST') return null;
  const administrator = await authenticateNativeAdmin(request, env);
  if (!administrator) return failure(401, 'UNAUTHORIZED', 'Administrator authentication is required');
  const stored = await getNativePluginConfig(env, 'shipping');
  if (!stored?.enabled) return failure(404, 'PLUGIN_DISABLED', 'The shipping plugin is not enabled');
  const orderId = decodeURIComponent(match[1]!);

  if (request.method === 'GET') {
    const row = await env.DB.prepare(
      `SELECT external_order_id, tracking_number, response_json, created_at, updated_at
       FROM native_shipping_provider_orders
       WHERE provider_key = 'kuaidi100' AND operation = 'label.order' AND order_id = ?1 AND state = 'COMPLETED'
       ORDER BY updated_at DESC LIMIT 1`,
    ).bind(orderId).first<{
      external_order_id: string | null;
      tracking_number: string | null;
      response_json: string | null;
      created_at: string;
      updated_at: string;
    }>();
    const settings = kuaidi100Settings(stored.config);
    const parsedResp = row ? json(row.response_json) : null;
    const media = parsedResp ? extractKuaidi100LabelMedia(parsedResp) : { labelImages: [], labelUrl: null };
    return success({
      orderId,
      printerSiid: settings.printerSiid,
      kuaimaiEnabled: settings.kuaimaiEnabled && Boolean(settings.kuaimaiAppId && settings.kuaimaiAppSecret && settings.kuaimaiDeviceSn),
      kuaimaiDeviceSn: settings.kuaimaiDeviceSn,
      labelWidthMm: settings.kuaimaiLabelWidthMm,
      labelHeightMm: settings.kuaimaiLabelHeightMm,
      lastPrint: row ? {
        taskId: row.external_order_id,
        trackingNumber: row.tracking_number,
        siid: settings.printerSiid,
        labelImages: media.labelImages,
        labelUrl: media.labelUrl,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      } : null,
    });
  }

  const orderRow = await env.DB.prepare(
    'SELECT payload, user_id, status FROM native_order_snapshots WHERE id = ?1',
  ).bind(orderId).first<{ payload: string; user_id: string; status: string }>();
  if (!orderRow) return failure(404, 'ORDER_NOT_FOUND', 'Order not found');
  const order = object(json(orderRow.payload));
  const fromStatus = string(order.status) ?? orderRow.status;
  if (fromStatus === 'CANCELLED') {
    return failure(409, 'ORDER_CANCELLED', 'Cancelled orders cannot be cloud-printed');
  }
  const items = Array.isArray(order.items) ? order.items as JsonObject[] : [];
  if (items.some((item) => typeof item.productId === 'string' && item.productId.startsWith('boss-'))) {
    return failure(409, 'ESIM_NO_LABEL', 'eSIM orders do not require a physical shipping label');
  }

  const body = object(await request.json<unknown>().catch(() => null));
  const settings = kuaidi100Settings(stored.config);
  const summary = cloudPrintSummary(settings);
  const printMode = normalizePrintMode(body.printMode) ?? (summary.defaultMode as WaybillPrintMode);
  const siid = string(body.siid) ?? settings.printerSiid;
  const kuaimaiSn = string(body.kuaimaiSn) ?? string(body.sn) ?? settings.kuaimaiDeviceSn;
  const carrierRaw = string(body.carrierCode) ?? (summary.defaultCarrierCode as string | null);
  const matchedCarrier = carrierRaw ? (getCarrier(carrierRaw.toLowerCase()) ?? matchCarrierByName(carrierRaw)) : null;
  const carrierCode = matchedCarrier?.code ?? carrierRaw?.toLowerCase() ?? null;
  const kuaidicom = string(body.kuaidicom) ?? (carrierCode ? kuaidi100CodeFor(carrierCode) : null) ?? carrierCode;
  const resolvedAccount = resolveCarrierWaybillAccount(settings, carrierCode);
  const partnerId = string(body.partnerId) ?? resolvedAccount.partnerId;
  const partnerKey = string(body.partnerKey) ?? resolvedAccount.partnerKey;
  const partnerSecret = string(body.partnerSecret) ?? resolvedAccount.partnerSecret;
  const net = string(body.net) ?? resolvedAccount.net;
  const tempId = string(body.tempId) ?? resolvedAccount.tempId ?? (kuaidicom ? defaultKuaidi100TempIdFor(kuaidicom) : null);
  if (printMode === 'kuaidi100_cloud' && !siid) return failure(400, 'SIID_REQUIRED', 'Cloud printer device ID (siid) is required');
  if (printMode === 'kuaimai' && !kuaimaiSn) return failure(400, 'SN_REQUIRED', 'KuaiMai printer serial number (sn) is required');
  if (!partnerId) return failure(400, 'PARTNER_ID_REQUIRED', 'E-waybill partnerId is required');
  if (!tempId) return failure(400, 'TEMP_ID_REQUIRED', 'Label template ID (tempId) is required');
  if (!kuaidicom) return failure(400, 'CARRIER_REQUIRED', 'Carrier code is required for cloud printing');

  const derivedRec = formatShippingAddress(order.shippingAddress);
  const recOverride = object(body.recMan);
  const recMan: JsonObject = {
    name: string(recOverride.name) ?? derivedRec.name,
    printAddr: string(recOverride.printAddr) ?? derivedRec.printAddr,
    ...(string(recOverride.mobile) ?? derivedRec.mobile ? { mobile: string(recOverride.mobile) ?? derivedRec.mobile } : {}),
    ...(string(recOverride.tel) ? { tel: string(recOverride.tel) } : {}),
  };
  const sendOverride = object(body.sendMan);
  const sendMan: JsonObject = {
    name: string(sendOverride.name) ?? settings.senderName ?? '',
    printAddr: string(sendOverride.printAddr) ?? settings.senderAddress ?? '',
    ...(string(sendOverride.mobile) ?? settings.senderMobile ? { mobile: string(sendOverride.mobile) ?? settings.senderMobile } : {}),
    ...(string(sendOverride.tel) ? { tel: string(sendOverride.tel) } : {}),
  };

  const countRaw = Number(body.count);
  const count = Number.isInteger(countRaw) && countRaw >= 1 ? countRaw : 1;
  const cargo = string(body.cargo) ?? deriveOrderCargo(order, settings.defaultCargo);
  const note = string(body.remark) ?? string(body.note);
  const reference = string(body.reference) ?? `cloud-label-${orderId}`;
  const labelInput: JsonObject = {
    printType: printMode === 'kuaidi100_cloud' ? 'CLOUD' : 'IMAGE',
    ...(printMode === 'kuaidi100_cloud' && siid ? { siid } : {}),
    kuaidicom,
    partnerId,
    tempId,
    payType: normalizePayType(body.payType ?? resolvedAccount.payType),
    expType: string(body.expType) ?? resolvedAccount.expType,
    recMan,
    sendMan,
    cargo,
    count,
    ...(partnerKey ? { partnerKey } : {}),
    ...(partnerSecret ? { partnerSecret } : {}),
    ...(net ? { net } : {}),
    ...(note ? { remark: note } : {}),
  };

  try {
    const provider = await kuaidi100(env);
    const created = await providerCreate(env, 'kuaidi100', reference, 'label.order', orderId, labelInput, async () => {
      for (let attempt = 1; attempt <= 2; attempt++) {
        if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, 750));
        try {
          return await provider.createLabel(labelInput);
        } catch (error) {
          if (!(error instanceof ShippingProviderError) || !error.retryable || attempt === 2) throw error;
        }
      }
      throw new ShippingProviderError('Kuaidi100 label creation failed', 'PROVIDER_ERROR');
    });
    const identity = extractProviderIdentity(created.response);
    const trackingNumber = identity.trackingNumber;
    const taskId = identity.externalOrderId;
    const media = extractKuaidi100LabelMedia(created.response);
    let labelImages = media.labelImages;
    const labelUrl = media.labelUrl;

    let kuaimaiDispatched = false;
    let kuaimaiJobIds: string[] = [];
    let kuaimaiError: string | null = null;
    if (printMode === 'kuaimai' && kuaimaiSn) {
      try {
        if (labelImages.length === 0 && labelUrl) {
          const imgRes = await fetch(labelUrl);
          if (imgRes.ok) {
            const buf = await imgRes.arrayBuffer();
            if (buf.byteLength > 0) labelImages = [arrayBufferToBase64(buf)];
          }
        }
        if (labelImages.length === 0) {
          kuaimaiError = 'Kuaidi100 did not return a printable label image';
        } else {
          const kmResp = await (await kuaimai(env)).printLabelImages({
            sn: kuaimaiSn,
            imagesBase64: labelImages,
            widthMm: settings.kuaimaiLabelWidthMm,
            heightMm: settings.kuaimaiLabelHeightMm,
            printTimes: 1,
          });
          const kmData = object(kmResp.data);
          kuaimaiJobIds = Array.isArray(kmData.jobIds)
            ? kmData.jobIds.map(string).filter((v): v is string => Boolean(v))
            : [];
          kuaimaiDispatched = true;
        }
      } catch (err) {
        kuaimaiError = err instanceof Error ? err.message : 'KuaiMai print dispatch failed';
      }
    }

    const finalCarrierCode = carrierCode ?? kuaidicom;
    const carrierName = matchedCarrier?.name ?? finalCarrierCode;
    const trackingUrl = trackingNumber ? trackingUrlFor(finalCarrierCode, trackingNumber) : null;

    let shipped = false;
    let trackingSubscribed = false;
    if (body.autoShip !== false && trackingNumber) {
      const shipmentId = await upsertSupplierShipment(env.DB, {
        orderId,
        carrierName,
        carrierCode: finalCarrierCode,
        trackingNumber,
        trackingUrl,
        status: 'SHIPPED',
      });
      const now = new Date().toISOString();
      Object.assign(order, { status: 'SHIPPED', updatedAt: now });
      if (note) order.adminNote = note;
      await env.DB.batch([
        env.DB.prepare('UPDATE native_order_snapshots SET status = ?1, payload = ?2, source_updated_at = ?3 WHERE id = ?4')
          .bind('SHIPPED', JSON.stringify(order), now, orderId),
        env.DB.prepare(
          `INSERT INTO native_order_audit (id, order_id, actor_id, action, from_status, to_status, payload, created_at)
           VALUES (?1, ?2, ?3, 'order.cloud_print_ship', ?4, 'SHIPPED', ?5, ?6)`,
        ).bind(
          crypto.randomUUID(), orderId, administrator.id, fromStatus,
          JSON.stringify({ printMode, carrierCode: finalCarrierCode, carrierName, kuaidicom, trackingNumber, taskId, siid: printMode === 'kuaidi100_cloud' ? siid : null, kuaimaiSn: printMode === 'kuaimai' ? kuaimaiSn : null, kuaimaiJobIds, note, replayed: created.replayed }),
          now,
        ),
        env.DB.prepare(
          `INSERT INTO native_bokmoo_notifications (id, user_id, type, title, body, metadata_json, created_at)
           VALUES (?1, ?2, 'order', ?3, ?4, ?5, ?6)`,
        ).bind(
          crypto.randomUUID(), orderRow.user_id, 'Order shipped',
          `Order ${orderId} has shipped via ${carrierName}. Tracking: ${trackingNumber}${trackingUrl ? ` (${trackingUrl})` : ''}`,
          JSON.stringify({ orderId, trackingNumber, carrier: carrierName, scope: 'domestic', provider: printMode === 'kuaimai' ? 'kuaimai' : 'kuaidi100', taskId }),
          now,
        ),
      ]);
      shipped = true;
      if (shipmentId) {
        try {
          const { enqueueShipmentEmail } = await import('./mail-outbox');
          await enqueueShipmentEmail(env as never, { orderId, shipmentId, status: 'SHIPPED', carrier: carrierName, trackingNumber, trackingUrl });
        } catch {
          // Best-effort: never fail label print if email enqueue is unavailable.
        }
      }
      try {
        const sub = await subscribeKuaidi100Tracking(env, orderId, finalCarrierCode, trackingNumber);
        trackingSubscribed = sub.subscribed;
      } catch {
        // Best-effort: subscription failure never blocks shipping.
      }
    }

    return success({
      orderId,
      printMode,
      carrierCode: finalCarrierCode,
      carrierName,
      kuaidicom,
      trackingNumber,
      trackingUrl,
      taskId,
      siid: printMode === 'kuaidi100_cloud' ? siid : null,
      kuaimaiSn: printMode === 'kuaimai' ? kuaimaiSn : null,
      kuaimaiDispatched,
      kuaimaiJobIds,
      kuaimaiError,
      labelImages,
      labelUrl,
      labelWidthMm: settings.kuaimaiLabelWidthMm,
      labelHeightMm: settings.kuaimaiLabelHeightMm,
      shipped,
      replayed: created.replayed,
      trackingSubscribed,
      providerResponse: created.response,
    });
  } catch (error) {
    return providerFailure(error);
  }
}

/**
 * Auto-subscribe a freshly shipped order to Kuaidi100 tracking push, so
 * domestic shipments update their timeline without any operator action.
 * Best-effort: a failed subscription never fails the ship operation; the
 * subscription is recorded in native_shipping_provider_orders so the
 * webhook can match incoming pushes back to the order.
 */
export async function subscribeKuaidi100Tracking(
  env: NativeShippingEnv, orderId: string, carrierCode: string, trackingNumber: string,
): Promise<{ subscribed: boolean; reason?: string }> {
  const stored = await getNativePluginConfig(env, 'shipping');
  if (!stored?.enabled) return { subscribed: false, reason: 'PLUGIN_DISABLED' };
  const settings = kuaidi100Settings(stored.config);
  if (!settings.enabled || !settings.key || !settings.secret) return { subscribed: false, reason: 'KUAIDI100_NOT_CONFIGURED' };
  if (!settings.callbackUrl) return { subscribed: false, reason: 'CALLBACK_URL_MISSING' };
  const company = kuaidi100CodeFor(carrierCode);
  if (!company) return { subscribed: false, reason: 'CARRIER_NOT_SUPPORTED' };
  const number = trackingNumber.trim().toUpperCase();
  if (number.length < 6 || number.length > 32) return { subscribed: false, reason: 'TRACKING_NUMBER_OUT_OF_RANGE' };

  const existing = await env.DB.prepare(
    "SELECT state FROM native_shipping_provider_orders WHERE provider_key = 'kuaidi100' AND operation = 'tracking.subscribe' AND merchant_reference = ?1",
  ).bind(number).first<{ state: string }>();
  if (existing?.state === 'COMPLETED') return { subscribed: true, reason: 'ALREADY_SUBSCRIBED' };

  const provider = new Kuaidi100NativeProvider({
    key: settings.key,
    secret: settings.secret,
    customer: settings.customer ?? undefined,
    environment: settings.environment,
    ...(settings.apiBaseUrl ? { apiBaseUrl: settings.apiBaseUrl } : {}),
    ...(settings.pollBaseUrl ? { pollBaseUrl: settings.pollBaseUrl } : {}),
  });
  let response: JsonObject | null = null;
  try {
    // The Kuaidi100 edge from Cloudflare egresses is unreliable (resets and
    // 520s within seconds); one immediate retry covers the transient tail.
    for (let attempt = 1; attempt <= 2 && response === null; attempt++) {
      if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, 750));
      try {
        response = await provider.subscribe({
          company,
          number,
          parameters: {
            callbackurl: settings.callbackUrl,
            ...(settings.callbackSalt ? { salt: settings.callbackSalt } : {}),
          },
        });
      } catch (error) {
        if (error instanceof ShippingProviderError && !error.retryable) throw error;
        if (attempt === 2) throw error;
      }
    }
    await env.DB.prepare(
      `INSERT INTO native_shipping_provider_orders
       (id, provider_key, merchant_reference, order_id, operation, request_hash, state, tracking_number, response_json, created_at, updated_at)
       VALUES (?1, 'kuaidi100', ?2, ?3, 'tracking.subscribe', ?4, 'COMPLETED', ?5, ?6, ?7, ?7)
       ON CONFLICT (provider_key, operation, merchant_reference) DO UPDATE SET
         state = 'COMPLETED', order_id = excluded.order_id, response_json = excluded.response_json,
         tracking_number = excluded.tracking_number, error_code = NULL, error_message = NULL, updated_at = excluded.updated_at`,
    ).bind(
      crypto.randomUUID(), number, orderId,
      await sha256Hex(`${company}:${number}`), number,
      JSON.stringify(response), new Date().toISOString(),
    ).run();
    return { subscribed: true };
  } catch (error) {
    const normalized = error instanceof ShippingProviderError ? error : new ShippingProviderError('Kuaidi100 subscribe failed', 'PROVIDER_ERROR');
    await env.DB.prepare(
      `INSERT INTO native_shipping_provider_orders
       (id, provider_key, merchant_reference, order_id, operation, request_hash, state, tracking_number, error_code, error_message, created_at, updated_at)
       VALUES (?1, 'kuaidi100', ?2, ?3, 'tracking.subscribe', ?4, 'FAILED', ?5, ?6, ?7, ?8, ?8)
       ON CONFLICT (provider_key, operation, merchant_reference) DO UPDATE SET
         state = 'FAILED', order_id = excluded.order_id, error_code = excluded.error_code,
         error_message = excluded.error_message, updated_at = excluded.updated_at`,
    ).bind(
      crypto.randomUUID(), number, orderId,
      await sha256Hex(`${company}:${number}`), number,
      normalized.code, normalized.message, new Date().toISOString(),
    ).run().catch(() => undefined);
    return { subscribed: false, reason: normalized.code };
  }
}

export async function tryNativeShipping(request: Request, env: NativeShippingEnv): Promise<Response | null> {
  const url = new URL(request.url);
  const path = providerPath(url.pathname);
  if (path === '/admin/webhooks/kuaidi100' && request.method === 'POST') return kuaidi100Webhook(request, env);
  if (path === '/admin/webhooks/kuaidi100-border' && request.method === 'POST') return kuaidi100BorderWebhook(request, env);
  if (path?.startsWith('/admin/providers/') && request.method === 'POST') return adminProviderRequest(request, env, path);
  const pickupQuotes = path ? await adminPickupQuotes(request, env, path) : null;
  if (pickupQuotes) return pickupQuotes;
  const manualPickup = path ? await adminManualPickupPrint(request, env, path) : null;
  if (manualPickup) return manualPickup;
  const listShipments = path ? await adminListShipments(request, env, path) : null;
  if (listShipments) return listShipments;
  const cancelShipment = path ? await adminCancelShipment(request, env, path) : null;
  if (cancelShipment) return cancelShipment;
  const trackShipment = path ? await adminTrackShipment(request, env, path) : null;
  if (trackShipment) return trackShipment;
  const pickupPrint = path ? await adminOrderPickupPrint(request, env, path) : null;
  if (pickupPrint) return pickupPrint;
  const cloudPrint = path ? await adminOrderCloudPrint(request, env, path) : null;
  if (cloudPrint) return cloudPrint;
  const shipForm = path ? await adminShipForm(request, env, path) : null;
  if (shipForm) return shipForm;
  if (url.pathname === '/api/v1/shipping/calculate' && request.method === 'POST') {
    const body = await request.json<ShippingRequest>().catch(() => null);
    const result = body ? calculate(body) : null;
    return result ? success(result) : failure(400, 'VALIDATION_ERROR', 'Shipping items are required');
  }

  if (url.pathname !== '/api/v1/shipping/select' || request.method !== 'POST') return null;
  // Signed out is an answer, not "not mine": declining sent the request on to the fallback
  // proxy, which a self-hosted instance only forwards back to itself.
  const user = await authenticateNativeUser(request, env);
  if (!user) return failure(401, 'UNAUTHORIZED', 'Login required');
  const body = await request.json<ShippingRequest & { methodId?: unknown; pluginSlug?: unknown }>().catch(() => null);
  const calculated = body ? calculate(body) : null;
  if (!calculated || body?.methodId !== manualMethod.methodId || body.pluginSlug !== manualMethod.pluginSlug) {
    return failure(404, 'INVALID_SHIPPING_METHOD', 'Selected shipping method is not available');
  }
  if (!calculated.requiresShipping) {
    return failure(404, 'INVALID_SHIPPING_METHOD', 'Selected shipping method is not available');
  }
  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO native_shipping_selections
      (user_id, method_id, method_name, plugin_slug, shipping_amount, selected_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6)
     ON CONFLICT(user_id) DO UPDATE SET method_id = excluded.method_id,
       method_name = excluded.method_name, plugin_slug = excluded.plugin_slug,
       shipping_amount = excluded.shipping_amount, selected_at = excluded.selected_at`,
  ).bind(user.id, manualMethod.methodId, manualMethod.methodName, manualMethod.pluginSlug, manualMethod.rate, now).run();
  return success({ selected: true, shippingAmount: manualMethod.rate, methodName: manualMethod.methodName });
}
