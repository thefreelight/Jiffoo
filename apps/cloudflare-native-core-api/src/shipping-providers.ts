type JsonObject = Record<string, unknown>;
type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export class ShippingProviderError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly retryable = false,
    readonly outcomeUnknown = false,
    readonly response?: unknown,
  ) {
    super(message);
    this.name = 'ShippingProviderError';
  }
}

function utf8(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function rotateLeft(value: number, shift: number): number {
  return (value << shift) | (value >>> (32 - shift));
}

// MD5 is required by both carrier protocols but is not exposed by WebCrypto.
// This compact implementation operates on bytes and is safe in Workers.
export function md5Hex(value: string): string {
  const input = utf8(value);
  const length = input.length;
  const paddedLength = (((length + 8) >>> 6) + 1) * 64;
  const bytes = new Uint8Array(paddedLength);
  bytes.set(input);
  bytes[length] = 0x80;
  const bitLength = length * 8;
  const view = new DataView(bytes.buffer);
  view.setUint32(paddedLength - 8, bitLength >>> 0, true);
  view.setUint32(paddedLength - 4, Math.floor(bitLength / 0x100000000), true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const shifts = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
  const constants = Array.from({ length: 64 }, (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000) >>> 0);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    const words = Array.from({ length: 16 }, (_, index) => view.getUint32(offset + index * 4, true));
    let a = a0; let b = b0; let c = c0; let d = d0;
    for (let index = 0; index < 64; index += 1) {
      let f: number; let wordIndex: number;
      if (index < 16) { f = (b & c) | (~b & d); wordIndex = index; }
      else if (index < 32) { f = (d & b) | (~d & c); wordIndex = (5 * index + 1) % 16; }
      else if (index < 48) { f = b ^ c ^ d; wordIndex = (3 * index + 5) % 16; }
      else { f = c ^ (b | ~d); wordIndex = (7 * index) % 16; }
      const next = d;
      d = c;
      c = b;
      const shift = shifts[Math.floor(index / 16) * 4 + (index % 4)]!;
      b = (b + rotateLeft((a + f + constants[index]! + words[wordIndex]!) | 0, shift)) | 0;
      a = next;
    }
    a0 = (a0 + a) | 0; b0 = (b0 + b) | 0; c0 = (c0 + c) | 0; d0 = (d0 + d) | 0;
  }
  return [a0, b0, c0, d0].map((word) => [0, 8, 16, 24]
    .map((shift) => ((word >>> shift) & 0xff).toString(16).padStart(2, '0')).join('')).join('');
}

export function signKuaidi100(rawParam: string, timestamp: string, key: string, secret: string): string {
  return md5Hex(`${rawParam}${timestamp}${key}${secret}`).toUpperCase();
}

export function signKuaidi100Query(rawParam: string, key: string, customer: string): string {
  return md5Hex(`${rawParam}${key}${customer}`).toUpperCase();
}

export function signKuaidi100Webhook(rawParam: string, salt: string): string {
  return md5Hex(`${rawParam}${salt}`).toUpperCase();
}

export function constantTimeTextEqual(left: string, right: string): boolean {
  const leftBytes = utf8(left);
  const rightBytes = utf8(right);
  let difference = leftBytes.length ^ rightBytes.length;
  const length = Math.max(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  return difference === 0;
}

async function responseJson(response: Response, provider: string, mutation: boolean): Promise<JsonObject> {
  const text = await response.text();
  let payload: unknown;
  try { payload = JSON.parse(text); } catch {
    throw new ShippingProviderError(`${provider} returned a non-JSON response`, 'INVALID_PROVIDER_RESPONSE', response.status >= 500, mutation && response.status >= 500, text);
  }
  const record = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload as JsonObject : {};
  if (!response.ok) throw new ShippingProviderError(`${provider} request failed`, `HTTP_${response.status}`, response.status === 429 || response.status >= 500, mutation && response.status >= 500, payload);
  return record;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ShippingProviderError(`${field} is required`, 'VALIDATION_ERROR');
  }
  return value.trim();
}

function requiredContact(value: unknown, field: string): void {
  const contact = value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
  requiredString(contact.name, `${field}.name`);
  requiredString(contact.printAddr, `${field}.printAddr`);
  if (!stringValue(contact.mobile) && !stringValue(contact.tel)) {
    throw new ShippingProviderError(`${field}.mobile or ${field}.tel is required`, 'VALIDATION_ERROR');
  }
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function kuaidi100Code(result: JsonObject): string {
  return String(result.returnCode ?? result.code ?? result.status ?? '');
}

function assertKuaidi100Success(result: JsonObject, mutation: boolean): JsonObject {
  const code = kuaidi100Code(result);
  if (result.success === true || result.result === true || code === '200') return result;
  const message = String(result.message ?? 'Kuaidi100 request failed');
  const definiteRejection = result.result === false || result.success === false || /失败|不可达|无运力|不可用|不支持|余额不足|签名|参数/.test(message);
  const retryable = !definiteRejection && (code === '500' || code.startsWith('5'));
  throw new ShippingProviderError(
    message,
    code || 'PROVIDER_ERROR',
    retryable,
    mutation && retryable,
    result,
  );
}

function timeoutSignal(timeoutMs: number): { signal: AbortSignal; clear: () => void } {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  return { signal: controller.signal, clear: () => clearTimeout(timeout) };
}

export interface Kuaidi100Config {
  key: string;
  secret: string;
  customer?: string;
  environment?: 'test' | 'live';
  timeoutMs?: number;
  /** Override for https://api.kuaidi100.com (label orders); e.g. a CN-egress relay. */
  apiBaseUrl?: string;
  /** Override for https://poll.kuaidi100.com (query/subscribe/pickup); e.g. a CN-egress relay. */
  pollBaseUrl?: string;
}

export class Kuaidi100NativeProvider {
  private readonly apiBase: string;
  private readonly pollBase: string;

  constructor(private readonly config: Kuaidi100Config, private readonly fetchImpl: FetchLike = (...args) => fetch(...args), private readonly clock = Date.now) {
    this.apiBase = (config.apiBaseUrl ?? 'https://api.kuaidi100.com').replace(/\/$/, '');
    this.pollBase = (config.pollBaseUrl ?? 'https://poll.kuaidi100.com').replace(/\/$/, '');
  }

  private async signed(url: string, method: string, payload: JsonObject): Promise<JsonObject> {
    const rawParam = JSON.stringify(payload);
    const timestamp = String(this.clock());
    const body = new URLSearchParams({ method, key: this.config.key, t: timestamp, param: rawParam, sign: signKuaidi100(rawParam, timestamp, this.config.key, this.config.secret) });
    const timeout = timeoutSignal(this.config.timeoutMs ?? 25_000);
    try {
      const response = await this.fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: timeout.signal });
      return assertKuaidi100Success(await responseJson(response, 'Kuaidi100', true), true);
    } catch (error) {
      if (error instanceof ShippingProviderError) throw error;
      throw new ShippingProviderError(timeout.signal.aborted ? 'Kuaidi100 request timed out' : 'Kuaidi100 network request failed', timeout.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR', true, true);
    } finally { timeout.clear(); }
  }

  createLabel(payload: JsonObject): Promise<JsonObject> {
    requiredString(payload.printType, 'printType');
    requiredString(payload.kuaidicom, 'kuaidicom');
    requiredString(payload.cargo, 'cargo');
    requiredContact(payload.recMan, 'recMan');
    requiredContact(payload.sendMan, 'sendMan');
    if (!Number.isInteger(payload.count) || Number(payload.count) < 1) throw new ShippingProviderError('count must be a positive integer', 'VALIDATION_ERROR');
    return this.signed(`${this.apiBase}/label/order`, 'order', payload);
  }

  reprintLabel(payload: JsonObject): Promise<JsonObject> {
    const taskId = requiredString(payload.taskId, 'taskId');
    const siid = stringValue(payload.siid);
    return this.signed(`${this.pollBase}/printapi/printtask.do`, 'printOld', {
      ...payload,
      taskId,
      ...(siid ? { siid } : {}),
    });
  }

  cancelLabel(payload: JsonObject): Promise<JsonObject> {
    requiredString(payload.kuaidicom, 'kuaidicom');
    requiredString(payload.kuaidinum, 'kuaidinum');
    return this.signed(`${this.apiBase}/label/order`, 'cancel', payload);
  }

  createPickup(payload: JsonObject): Promise<JsonObject> {
    for (const field of ['kuaidicom', 'recManName', 'recManPrintAddr', 'sendManName', 'sendManPrintAddr', 'callBackUrl']) requiredString(payload[field], field);
    if (!stringValue(payload.recManMobile) && !stringValue(payload.recManTel)) throw new ShippingProviderError('recManMobile or recManTel is required', 'VALIDATION_ERROR');
    if (!stringValue(payload.sendManMobile) && !stringValue(payload.sendManTel)) throw new ShippingProviderError('sendManMobile or sendManTel is required', 'VALIDATION_ERROR');
    const endpoint = this.config.environment === 'test'
      ? 'http://e-test.kuaidilab.com/api/order/borderapi.do'
      : `${this.pollBase}/order/borderapi.do`;
    return this.signed(endpoint, 'bOrder', payload);
  }

  cancelPickup(payload: { taskId: string; orderId: string; cancelMsg?: string }): Promise<JsonObject> {
    const taskId = requiredString(payload.taskId, 'taskId');
    const orderId = requiredString(payload.orderId, 'orderId');
    const cancelMsg = (payload.cancelMsg?.trim() || '暂时不寄件了').slice(0, 30);
    const endpoint = this.config.environment === 'test'
      ? 'http://e-test.kuaidilab.com/api/order/borderapi.do'
      : `${this.pollBase}/order/borderapi.do`;
    return this.signed(endpoint, 'cancel', { taskId, orderId, cancelMsg });
  }

  queryBorderPrice(payload: JsonObject): Promise<JsonObject> {
    for (const field of ['kuaidicom', 'sendManPrintAddr', 'recManPrintAddr']) requiredString(payload[field], field);
    const endpoint = this.config.environment === 'test'
      ? 'http://e-test.kuaidilab.com/api/order/borderapi.do'
      : `${this.pollBase}/order/borderapi.do`;
    return this.signed(endpoint, 'price', payload);
  }

  async query(payload: JsonObject): Promise<JsonObject> {
    const rawParam = JSON.stringify(payload);
    const customer = this.config.customer || this.config.key;
    const body = new URLSearchParams({ customer, sign: signKuaidi100Query(rawParam, this.config.key, customer), param: rawParam });
    requiredString(payload.com, 'com');
    const number = requiredString(payload.num, 'num');
    if (number.length < 6 || number.length > 32) throw new ShippingProviderError('num must contain 6 to 32 characters', 'VALIDATION_ERROR');
    const timeout = timeoutSignal(this.config.timeoutMs ?? 25_000);
    try {
      return assertKuaidi100Success(await responseJson(await this.fetchImpl(`${this.pollBase}/poll/query.do`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: timeout.signal }), 'Kuaidi100', false), false);
    } catch (error) {
      if (error instanceof ShippingProviderError) throw error;
      throw new ShippingProviderError(timeout.signal.aborted ? 'Kuaidi100 request timed out' : 'Kuaidi100 network request failed', timeout.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR', true, false);
    } finally { timeout.clear(); }
  }

  async subscribe(payload: JsonObject): Promise<JsonObject> {
    requiredString(payload.company, 'company');
    const number = requiredString(payload.number, 'number');
    if (number.length < 6 || number.length > 32) throw new ShippingProviderError('number must contain 6 to 32 characters', 'VALIDATION_ERROR');
    const parameters = payload.parameters && typeof payload.parameters === 'object' && !Array.isArray(payload.parameters)
      ? payload.parameters as JsonObject
      : {};
    requiredString(parameters.callbackurl, 'parameters.callbackurl');
    const rawParam = JSON.stringify({ ...payload, key: this.config.key });
    const body = new URLSearchParams({ schema: 'json', param: rawParam });
    const timeout = timeoutSignal(this.config.timeoutMs ?? 25_000);
    try {
      return assertKuaidi100Success(await responseJson(await this.fetchImpl(`${this.pollBase}/poll`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: timeout.signal }), 'Kuaidi100', false), false);
    } catch (error) {
      if (error instanceof ShippingProviderError) throw error;
      throw new ShippingProviderError(timeout.signal.aborted ? 'Kuaidi100 request timed out' : 'Kuaidi100 network request failed', timeout.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR', true, false);
    } finally { timeout.clear(); }
  }
}

const FOURPX_METHODS = {
  create: ['ds.xms.order.create', '1.1.0'], get: ['ds.xms.order.get', '1.1.0'],
  cancel: ['ds.xms.order.cancel', '1.0.0'], label: ['ds.xms.label.get', '1.1.0'], tracking: ['tr.order.tracking.get', '1.0.0'],
} as const;

export function signFourPx(input: { appKey: string; appSecret: string; method: string; version: string; timestamp: number; body: string }): string {
  return md5Hex(`app_key${input.appKey}formatjsonmethod${input.method}timestamp${input.timestamp}v${input.version}${input.body}${input.appSecret}`);
}

export class FourPxNativeProvider {
  constructor(private readonly config: { appKey: string; appSecret: string; environment: 'test' | 'live'; accessToken?: string; language?: string; timeoutMs?: number }, private readonly fetchImpl: FetchLike = (...args) => fetch(...args), private readonly clock = Date.now) {}

  private async call(operation: keyof typeof FOURPX_METHODS, payload: JsonObject): Promise<JsonObject> {
    const [method, version] = FOURPX_METHODS[operation];
    const body = JSON.stringify(payload);
    const timestamp = Math.trunc(this.clock());
    const query = new URLSearchParams({ method, app_key: this.config.appKey, v: version, timestamp: String(timestamp), format: 'json', sign: signFourPx({ appKey: this.config.appKey, appSecret: this.config.appSecret, method, version, timestamp, body }) });
    if (this.config.accessToken) query.set('access_token', this.config.accessToken);
    if (this.config.language) query.set('language', this.config.language);
    const endpoint = this.config.environment === 'test' ? 'https://open-test.4px.com/router/api/service' : 'https://open.4px.com/router/api/service';
    const timeout = timeoutSignal(this.config.timeoutMs ?? 25_000);
    try {
      const result = await responseJson(await this.fetchImpl(`${endpoint}?${query}`, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' }, body, signal: timeout.signal }), '4PX', operation === 'create' || operation === 'cancel');
      if (result.result !== '1' && result.result !== 1 && result.success !== true) {
        const errors = Array.isArray(result.errors) ? result.errors : [];
        const first = errors[0] && typeof errors[0] === 'object' ? errors[0] as JsonObject : {};
        throw new ShippingProviderError(String(first.error_msg ?? result.msg ?? '4PX request failed'), String(first.error_code ?? result.result ?? 'PROVIDER_ERROR'), String(first.error_code) === 'DS000006', false, result);
      }
      return result;
    } catch (error) {
      if (error instanceof ShippingProviderError) throw error;
      throw new ShippingProviderError(timeout.signal.aborted ? '4PX request timed out' : '4PX network request failed', timeout.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR', true, operation === 'create' || operation === 'cancel');
    } finally { timeout.clear(); }
  }

  create(payload: JsonObject): Promise<JsonObject> { return this.call('create', payload); }
  get(payload: JsonObject): Promise<JsonObject> { return this.call('get', payload); }
  cancel(payload: JsonObject): Promise<JsonObject> { return this.call('cancel', payload); }
  label(payload: JsonObject): Promise<JsonObject> { return this.call('label', payload); }
  tracking(payload: JsonObject): Promise<JsonObject> { return this.call('tracking', payload); }
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', utf8(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function serializeKuaiMaiValue(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/**
 * KuaiMai Cloud Print Open Platform signature:
 * exclude `sign`, null, undefined, and empty string `""` (keep `0`, `"0"`, `false`),
 * sort keys in ASCII ascending order, concatenate `key + value`, wrap with `appSecret`,
 * and take 32-char lowercase MD5.
 */
export function signKuaiMai(params: Record<string, unknown>, appSecret: string): string {
  const entries: Array<[string, string]> = [];
  for (const [key, raw] of Object.entries(params)) {
    if (key === 'sign') continue;
    const serialized = serializeKuaiMaiValue(raw);
    if (serialized === null) continue;
    entries.push([key, serialized]);
  }
  entries.sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const body = entries.map(([key, value]) => `${key}${value}`).join('');
  return md5Hex(`${appSecret}${body}${appSecret}`).toLowerCase();
}

export function stripBase64ImagePrefix(raw: string): string {
  return raw.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, '').replace(/\s+/g, '');
}

export function buildKuaiMaiTsplImageXml(
  base64: string,
  options: { widthMm?: number; heightMm?: number; direction?: 0 | 180 } = {},
): string {
  const width = Number.isFinite(options.widthMm) && (options.widthMm ?? 0) > 0 ? Math.round(options.widthMm!) : 76;
  const height = Number.isFinite(options.heightMm) && (options.heightMm ?? 0) > 0 ? Math.round(options.heightMm!) : 130;
  const direction = options.direction === 180 ? 180 : 0;
  return `<page><render width='${width}' height='${height}' direction='${direction}'><img x='0' y='0'>${stripBase64ImagePrefix(base64)}</img></render></page>`;
}

export function extractKuaidi100LabelMedia(response: unknown): { labelImages: string[]; labelUrl: string | null } {
  const root = response && typeof response === 'object' && !Array.isArray(response) ? response as JsonObject : {};
  const level1 = root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data as JsonObject : root;
  const level2 = level1.data && typeof level1.data === 'object' && !Array.isArray(level1.data) ? level1.data as JsonObject : level1;
  const sources = [level2, level1, root];

  let labelUrl: string | null = null;
  for (const src of sources) {
    for (const key of ['label', 'img', 'imgUrl', 'waybillUrl', 'shortUrl']) {
      const val = src[key];
      if (typeof val === 'string' && /^https?:\/\//i.test(val.trim())) {
        labelUrl = val.trim();
        break;
      }
    }
    if (labelUrl) break;
  }

  const images: string[] = [];
  const pushImage = (value: unknown) => {
    if (typeof value !== 'string') return;
    const trimmed = value.trim();
    if (!trimmed) return;
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        if (Array.isArray(parsed)) {
          for (const item of parsed) pushImage(item);
          return;
        }
      } catch {
        // Ignore invalid JSON and try raw string.
      }
    }
    if (/^https?:\/\//i.test(trimmed)) {
      if (!labelUrl) labelUrl = trimmed;
      return;
    }
    const clean = stripBase64ImagePrefix(trimmed);
    if (clean.length >= 16) images.push(clean);
  };

  for (const src of sources) {
    const rawImg = src.imgBase64;
    if (Array.isArray(rawImg)) {
      for (const item of rawImg) pushImage(item);
    } else if (typeof rawImg === 'string') {
      pushImage(rawImg);
    }
    if (images.length > 0) break;
  }

  return { labelImages: images, labelUrl };
}

export interface PickupLabelData {
  orderId: string;
  carrierName: string;
  trackingNumber: string;
  bulkpen: string | null;
  destName: string | null;
  pkgName: string | null;
  recipientName: string;
  recipientMobile: string;
  recipientAddress: string;
  senderName: string;
  senderMobile: string;
  senderAddress: string;
  cargo: string;
  remark: string | null;
  payMode: 'online' | 'offline';
  labelUrl?: string | null;
  labelImages?: string[];
}

export function extractKuaidi100BorderOrderMeta(response: unknown): {
  trackingNumber: string | null;
  taskId: string | null;
  bulkpen: string | null;
  destName: string | null;
  pkgName: string | null;
  expressName: string | null;
  labelUrl: string | null;
  labelImages: string[];
} {
  const root = response && typeof response === 'object' && !Array.isArray(response) ? response as JsonObject : {};
  const level1 = root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? root.data as JsonObject : root;
  const level2 = level1.data && typeof level1.data === 'object' && !Array.isArray(level1.data) ? level1.data as JsonObject : level1;
  const sources = [level2, level1, root];
  const pick = (keys: string[]): string | null => {
    for (const src of sources) {
      for (const key of keys) {
        const val = src[key];
        if (typeof val === 'string' && val.trim()) return val.trim();
      }
    }
    return null;
  };
  let eOrderRecord: JsonObject = {};
  for (const src of sources) {
    const raw = src.eOrder ?? src.eorder;
    if (typeof raw === 'string' && raw.trim()) {
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed) && parsed[0] && typeof parsed[0] === 'object') {
          eOrderRecord = parsed[0] as JsonObject;
          break;
        }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          eOrderRecord = parsed as JsonObject;
          break;
        }
      } catch {
        // Ignore unparseable eOrder.
      }
    } else if (Array.isArray(raw) && raw[0] && typeof raw[0] === 'object') {
      eOrderRecord = raw[0] as JsonObject;
      break;
    } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      eOrderRecord = raw as JsonObject;
      break;
    }
  }
  const pickE = (key: string): string | null => {
    const val = eOrderRecord[key];
    return typeof val === 'string' && val.trim() ? val.trim() : null;
  };
  const media = extractKuaidi100LabelMedia(response);
  const eOrderUrl = [pickE('label'), pickE('img'), pickE('imgUrl'), pickE('waybillUrl')].find((v) => v && /^https?:\/\//i.test(v)) ?? null;
  return {
    trackingNumber: pick(['kuaidinum', 'waybillNo']) ?? pickE('kuaidinum'),
    taskId: pick(['taskId', 'orderId']),
    bulkpen: pickE('bulkpen') ?? pick(['bulkpen']),
    destName: pickE('destName') ?? pickE('endName'),
    pkgName: pickE('pkgName'),
    expressName: pickE('expressName'),
    labelUrl: media.labelUrl ?? eOrderUrl,
    labelImages: media.labelImages,
  };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function fetchOfficialWaybillImageBase64(
  labelUrl: string,
  fetchImpl: FetchLike = (...args) => fetch(...args),
): Promise<string | null> {
  const cleanUrl = labelUrl.trim();
  if (!/^https?:\/\//i.test(cleanUrl)) return null;
  const timeout = timeoutSignal(15_000);
  try {
    const res = await fetchImpl(cleanUrl, { method: 'GET', redirect: 'follow', signal: timeout.signal });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    if (ct.startsWith('image/')) {
      const buf = new Uint8Array(await res.arrayBuffer());
      return buf.length >= 32 ? bytesToBase64(buf) : null;
    }
    if (ct.includes('text/html') || ct.includes('text/plain') || ct.includes('application/json')) {
      const text = await res.text();
      const dataUriMatch = text.match(/data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=\s]{32,})/i);
      if (dataUriMatch?.[1]) return stripBase64ImagePrefix(dataUriMatch[1]);
      const imgSrcMatch = text.match(/<img[^>]+src=["']([^"']+)["']/i);
      if (imgSrcMatch?.[1]) {
        const resolved = new URL(imgSrcMatch[1], res.url || cleanUrl).toString();
        if (resolved !== cleanUrl) {
          const imgRes = await fetchImpl(resolved, { method: 'GET', redirect: 'follow', signal: timeout.signal });
          if (imgRes.ok && (imgRes.headers.get('content-type') ?? '').toLowerCase().startsWith('image/')) {
            const buf = new Uint8Array(await imgRes.arrayBuffer());
            return buf.length >= 32 ? bytesToBase64(buf) : null;
          }
        }
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    timeout.clear();
  }
}

function escapeXmlText(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
  }[ch] ?? ch));
}

function displayUnits(text: string): number {
  let units = 0;
  for (const ch of text) {
    units += ch.charCodeAt(0) > 127 ? 2 : 1;
  }
  return units;
}

function wrapByDisplayUnits(text: string, maxUnits: number, maxLines: number): string[] {
  const clean = text.trim();
  if (!clean) return [];
  const lines: string[] = [];
  let current = '';
  let units = 0;
  for (const ch of clean) {
    const w = ch.charCodeAt(0) > 127 ? 2 : 1;
    if (units + w > maxUnits && current) {
      lines.push(current);
      if (lines.length >= maxLines) return lines;
      current = ch;
      units = w;
    } else {
      current += ch;
      units += w;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines;
}

export function maskChinaPhone(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned) return '';
  const digits = cleaned.replace(/\D/g, '');
  if (digits.length === 11) {
    return `${digits.slice(0, 3)}****${digits.slice(7)}`;
  }
  if (digits.length >= 7) {
    return `${digits.slice(0, 3)}****${digits.slice(-4)}`;
  }
  return cleaned;
}

function cleanWaybillCarrierTitle(raw: string): string {
  const stripped = raw.replace(/\s*\([^)]*\)\s*/g, '').trim();
  return (stripped || raw.trim() || '快递').slice(0, 10);
}

export function buildKuaiMaiPickupLabelXml(
  data: PickupLabelData,
  options: { widthMm?: number; heightMm?: number } = {},
): string {
  // KuaiMai tsplXmlWrite spec (open.iot.kuaimai.com):
  // <render width height> is in mm; all child x/y/width/height/xEnd/yEnd are in dots (8 dots = 1 mm at 203 DPI).
  const widthMm = Number.isFinite(options.widthMm) && (options.widthMm ?? 0) > 0 ? Math.round(options.widthMm!) : 76;
  const heightMm = Number.isFinite(options.heightMm) && (options.heightMm ?? 0) > 0 ? Math.round(options.heightMm!) : 130;
  const wDots = widthMm * 8;
  const hDots = heightMm * 8;
  const m = 16;
  const innerW = Math.max(320, wDots - m * 2);
  const xEnd = wDots - m;
  const yEnd = hDots - m;
  const sx = (v: number) => Math.round((v / 608) * wDots);
  const sy = (v: number) => Math.round((v / 1040) * hDots);

  const carrierTitle = cleanWaybillCarrierTitle(data.carrierName);
  const payBadge = data.payMode === 'offline' ? '线下现结' : '标准快递';
  const routing = (data.bulkpen || data.destName || data.pkgName || data.recipientAddress.slice(0, 12)).trim();
  const routingUnits = displayUnits(routing);
  const routingXM = routingUnits <= 22 ? 2 : 1;
  const routingYM = routingUnits <= 22 ? 3 : 2;
  const subRouting = [data.pkgName, data.destName].find((v) => v && v.trim() && v.trim() !== routing)?.trim() ?? '';

  const tracking = (data.trackingNumber || '').trim();
  const isPureDigits = /^\d+$/.test(tracking);
  const mainNarrow = isPureDigits && tracking.length <= 16 ? 3 : 2;
  const mainBcX = isPureDigits && tracking.length <= 16 ? sx(56) : sx(44);

  const parts: string[] = [
    `<page><render width='${widthMm}' height='${heightMm}'>`,
    `<box x='${m}' y='${m}' xEnd='${xEnd}' yEnd='${yEnd}' thickness='3' radius='0' />`,
    // Row 1: Carrier Header
    `<t x='${sx(28)}' y='${sy(34)}' font='TSS24.BF2' xMultiple='2' yMultiple='2' bold='1'>${escapeXmlText(carrierTitle)}</t>`,
    `<t x='${sx(436)}' y='${sy(32)}' font='TSS24.BF2' xMultiple='1' yMultiple='1' bold='1'>${escapeXmlText(payBadge)}</t>`,
    `<t x='${sx(436)}' y='${sy(66)}' font='TSS16.BF2' xMultiple='1' yMultiple='1' bold='0'>电子面单</t>`,
    `<bar x='${m}' y='${sy(104)}' width='${innerW}' height='3' />`,
    // Row 2: Giant 3-Segment Routing Code (大头笔) + Hub (集包地)
    `<t x='${sx(28)}' y='${sy(routingYM === 3 ? 122 : 132)}' font='TSS24.BF2' xMultiple='${routingXM}' yMultiple='${routingYM}' bold='1'>${escapeXmlText(routing.slice(0, 26))}</t>`,
  ];
  if (subRouting) {
    parts.push(`<t x='${sx(28)}' y='${sy(210)}' font='TSS24.BF2' xMultiple='1' yMultiple='1' bold='1'>集包地: ${escapeXmlText(subRouting.slice(0, 20))}</t>`);
  }
  parts.push(`<bar x='${m}' y='${sy(252)}' width='${innerW}' height='3' />`);

  // Row 3: Main Code128 Barcode + Centered Human-Readable Tracking Number
  if (tracking) {
    parts.push(`<bc x='${mainBcX}' y='${sy(268)}' codeType='128' height='${sy(112)}' style='2' rotate='0' narrow='${mainNarrow}' wide='${mainNarrow}'>${escapeXmlText(tracking)}</bc>`);
  }
  parts.push(`<bar x='${m}' y='${sy(424)}' width='${innerW}' height='3' />`);

  // Row 4: Recipient Box (收) — Privacy-masked mobile
  const colSplit = sx(84);
  const maskedRecMobile = maskChinaPhone(data.recipientMobile);
  const maskedSendMobile = maskChinaPhone(data.senderMobile);
  parts.push(`<bar x='${colSplit}' y='${sy(424)}' width='2' height='${sy(192)}' />`);
  parts.push(`<t x='${sx(26)}' y='${sy(496)}' font='TSS24.BF2' xMultiple='2' yMultiple='2' bold='1'>收</t>`);
  parts.push(`<t x='${sx(98)}' y='${sy(440)}' font='TSS24.BF2' xMultiple='1' yMultiple='1' bold='1'>${escapeXmlText(`${data.recipientName}  ${maskedRecMobile}`.trim().slice(0, 28))}</t>`);
  wrapByDisplayUnits(data.recipientAddress, 38, 4).forEach((line, idx) => {
    parts.push(`<t x='${sx(98)}' y='${sy(478 + idx * 32)}' font='TSS24.BF2' xMultiple='1' yMultiple='1' bold='0'>${escapeXmlText(line)}</t>`);
  });
  parts.push(`<bar x='${m}' y='${sy(616)}' width='${innerW}' height='2' />`);

  // Row 5: Sender Box (寄) — Privacy-masked mobile
  parts.push(`<bar x='${colSplit}' y='${sy(616)}' width='2' height='${sy(136)}' />`);
  parts.push(`<t x='${sx(38)}' y='${sy(672)}' font='TSS24.BF2' xMultiple='1' yMultiple='1' bold='1'>寄</t>`);
  parts.push(`<t x='${sx(98)}' y='${sy(628)}' font='TSS24.BF2' xMultiple='1' yMultiple='1' bold='1'>${escapeXmlText(`${data.senderName}  ${maskedSendMobile}`.trim().slice(0, 28))}</t>`);
  wrapByDisplayUnits(data.senderAddress, 54, 3).forEach((line, idx) => {
    parts.push(`<t x='${sx(98)}' y='${sy(662 + idx * 26)}' font='TSS16.BF2' xMultiple='1' yMultiple='1' bold='0'>${escapeXmlText(line)}</t>`);
  });
  parts.push(`<bar x='${m}' y='${sy(752)}' width='${innerW}' height='4' />`);

  // Row 6: Bottom Stub (副联 — Secondary Barcode + Cargo / Order / Signature + QR Code)
  if (tracking) {
    parts.push(`<bc x='${sx(56)}' y='${sy(768)}' codeType='128' height='${sy(68)}' style='2' rotate='0' narrow='2' wide='2'>${escapeXmlText(tracking)}</bc>`);
  }
  parts.push(`<bar x='${m}' y='${sy(874)}' width='${innerW}' height='2' />`);
  parts.push(`<t x='${sx(28)}' y='${sy(886)}' font='TSS24.BF2' xMultiple='1' yMultiple='1' bold='1'>品名: ${escapeXmlText((data.cargo || '日用品').slice(0, 15))}</t>`);
  parts.push(`<t x='${sx(28)}' y='${sy(922)}' font='TSS16.BF2' xMultiple='1' yMultiple='1' bold='0'>订单: ${escapeXmlText(data.orderId.slice(0, 24))}</t>`);
  const remarkLine = data.remark ? `备注: ${data.remark.slice(0, 20)}` : '隐私面单  已验视';
  parts.push(`<t x='${sx(28)}' y='${sy(950)}' font='TSS16.BF2' xMultiple='1' yMultiple='1' bold='0'>${escapeXmlText(remarkLine)}</t>`);
  parts.push(`<t x='${sx(28)}' y='${sy(986)}' font='TSS16.BF2' xMultiple='1' yMultiple='1' bold='0'>签收: ________  日期: ___/___</t>`);
  if (tracking) {
    parts.push(`<qrc x='${sx(452)}' y='${sy(884)}' eccLevel='M' cellWidth='5' mode='0' rotate='0' model='2' mask='S3'>${escapeXmlText(tracking)}</qrc>`);
  }

  parts.push('</render></page>');
  return parts.join('');
}

export function buildKuaiMaiTemplateRenderData(
  data: PickupLabelData,
  tableName = 'waybill',
  nowMs = Date.now(),
): Array<Record<string, Array<Record<string, string>>>> {
  const table = tableName.trim() || 'waybill';
  const cst = new Date(nowMs + 8 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const printTime = `${cst.getUTCFullYear()}-${pad(cst.getUTCMonth() + 1)}-${pad(cst.getUTCDate())} ${pad(cst.getUTCHours())}:${pad(cst.getUTCMinutes())}`;
  const row: Record<string, string> = {
    carrierName: cleanWaybillCarrierTitle(data.carrierName),
    trackingNumber: (data.trackingNumber || '').trim(),
    bulkpen: (data.bulkpen || data.destName || data.pkgName || '').trim(),
    pkgName: (data.pkgName || '').trim(),
    destName: (data.destName || '').trim(),
    recipientName: (data.recipientName || '').trim(),
    recipientMobile: maskChinaPhone(data.recipientMobile || ''),
    recipientAddress: (data.recipientAddress || '').trim(),
    senderName: (data.senderName || '').trim(),
    senderMobile: maskChinaPhone(data.senderMobile || ''),
    senderAddress: (data.senderAddress || '').trim(),
    cargo: (data.cargo || '日用品').trim(),
    orderId: (data.orderId || '').trim(),
    remark: (data.remark || '').trim(),
    payMode: data.payMode === 'offline' ? '线下现结' : '在线支付',
    printTime,
  };
  return [{ [table]: [row] }];
}

export interface KuaiMaiConfig {
  appId: string;
  appSecret: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
}

export class KuaiMaiNativeProvider {
  private readonly apiBase: string;

  constructor(
    private readonly config: KuaiMaiConfig,
    private readonly fetchImpl: FetchLike = (...args) => fetch(...args),
    private readonly clock = Date.now,
  ) {
    this.apiBase = (config.apiBaseUrl ?? 'https://cloud.kuaimai.com').replace(/\/+$/, '');
  }

  private async post(path: string, payload: JsonObject, mutation: boolean): Promise<JsonObject> {
    const params: JsonObject = {
      appId: requiredString(this.config.appId, 'kuaimai.appId'),
      timestamp: String(this.clock()),
      ...payload,
    };
    params.sign = signKuaiMai(params, requiredString(this.config.appSecret, 'kuaimai.appSecret'));
    const timeout = timeoutSignal(this.config.timeoutMs ?? 25_000);
    try {
      const response = await this.fetchImpl(`${this.apiBase}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(params),
        signal: timeout.signal,
      });
      const record = await responseJson(response, 'KuaiMai', mutation);
      if (record.status === false) {
        const code = record.code !== undefined && record.code !== null ? String(record.code) : 'PROVIDER_ERROR';
        throw new ShippingProviderError(
          String(record.message ?? record.exceptionMessage ?? 'KuaiMai request failed'),
          code,
          false,
          false,
          record,
        );
      }
      return record;
    } catch (error) {
      if (error instanceof ShippingProviderError) throw error;
      throw new ShippingProviderError(
        timeout.signal.aborted ? 'KuaiMai request timed out' : 'KuaiMai network request failed',
        timeout.signal.aborted ? 'TIMEOUT' : 'NETWORK_ERROR',
        true,
        mutation,
      );
    } finally { timeout.clear(); }
  }

  bindDevice(payload: { sn: string; deviceKey?: string; bindName?: string; noteName?: string }): Promise<JsonObject> {
    const sn = requiredString(payload.sn, 'sn');
    return this.post('/api/cloud/device/bindDevice', {
      sn,
      ...(stringValue(payload.deviceKey) ? { deviceKey: stringValue(payload.deviceKey) } : {}),
      ...(stringValue(payload.bindName) ? { bindName: stringValue(payload.bindName) } : {}),
      ...(stringValue(payload.noteName) ? { noteName: stringValue(payload.noteName) } : {}),
    }, true);
  }

  batchStatus(sns: string[]): Promise<JsonObject> {
    const cleaned = sns.map((sn) => sn.trim()).filter(Boolean);
    if (cleaned.length === 0) throw new ShippingProviderError('sn is required', 'VALIDATION_ERROR');
    return this.post('/api/cloud/device/batchStatus', { snsStr: JSON.stringify(cleaned) }, false);
  }

  printTsplXml(input: { sn: string; xmlStr: string; printTimes?: number }): Promise<JsonObject> {
    const sn = requiredString(input.sn, 'sn');
    const xmlStr = requiredString(input.xmlStr, 'xmlStr');
    const printTimes = input.printTimes && Number.isInteger(input.printTimes) && input.printTimes > 0 ? input.printTimes : 1;
    return this.post('/api/cloud/print/tsplXmlWrite', { sn, xmlStr, printTimes }, true);
  }

  printTsplTemplate(input: {
    sn: string;
    templateId: string | number;
    renderDataArray: Array<Record<string, Array<Record<string, string>>>>;
    printTimes?: number;
  }): Promise<JsonObject> {
    const sn = requiredString(input.sn, 'sn');
    const rawId = typeof input.templateId === 'number' ? String(input.templateId) : requiredString(input.templateId, 'templateId');
    const numericId = /^\d+$/.test(rawId) ? Number(rawId) : rawId;
    const printTimes = input.printTimes && Number.isInteger(input.printTimes) && input.printTimes > 0 ? input.printTimes : 1;
    return this.post('/api/cloud/print/tsplTemplatePrint', {
      sn,
      templateId: numericId,
      renderDataArray: JSON.stringify(input.renderDataArray),
      printTimes,
    }, true);
  }

  printLabelImages(input: {
    sn: string;
    imagesBase64: string[];
    widthMm?: number;
    heightMm?: number;
    direction?: 0 | 180;
    printTimes?: number;
  }): Promise<JsonObject> {
    const sn = requiredString(input.sn, 'sn');
    const cleaned = (input.imagesBase64 ?? []).map(stripBase64ImagePrefix).filter((img) => img.length >= 16);
    if (cleaned.length === 0) throw new ShippingProviderError('At least one base64 label image is required', 'VALIDATION_ERROR');
    const xmlPages = cleaned.map((img) => buildKuaiMaiTsplImageXml(img, {
      widthMm: input.widthMm,
      heightMm: input.heightMm,
      direction: input.direction,
    }));
    const printTimes = input.printTimes && Number.isInteger(input.printTimes) && input.printTimes > 0 ? input.printTimes : 1;
    return this.post('/api/cloud/print/tsplXmlWrite', xmlPages.length === 1
      ? { sn, xmlStr: xmlPages[0], printTimes }
      : { sn, jobs: xmlPages, printTimes }, true);
  }

  queryPrintResult(sn: string, jobIds: string[]): Promise<JsonObject> {
    const cleaned = jobIds.map((id) => id.trim()).filter(Boolean);
    if (cleaned.length === 0) throw new ShippingProviderError('jobIds is required', 'VALIDATION_ERROR');
    return this.post('/api/cloud/print/result', { sn: requiredString(sn, 'sn'), jobIdStr: JSON.stringify(cleaned) }, false);
  }
}

export interface ChinaAddressParts {
  province: string;
  city: string;
  county: string;
  location: string;
}

const DIRECT_MUNICIPALITIES = ['北京市', '上海市', '天津市', '重庆市', '北京', '上海', '天津', '重庆'];
const CITY_TO_PROVINCE: Record<string, string> = {
  '深圳市': '广东省', '广州市': '广东省', '东莞市': '广东省', '佛山市': '广东省', '珠海市': '广东省', '惠州市': '广东省', '中山市': '广东省',
  '杭州市': '浙江省', '宁波市': '浙江省', '温州市': '浙江省', '苏州市': '江苏省', '南京市': '江苏省', '无锡市': '江苏省',
  '成都市': '四川省', '武汉市': '湖北省', '西安市': '陕西省', '长沙市': '湖南省', '郑州市': '河南省', '青岛市': '山东省', '济南市': '山东省',
  '厦门市': '福建省', '福州市': '福建省', '合肥市': '安徽省', '昆明市': '云南省', '沈阳市': '辽宁省', '大连市': '辽宁省',
};

/**
 * Split a full Chinese address string into { province, city, county, location }
 * required by Yunyang Open Platform (CHECK_CHANNEL_INTELLECT / ADD_BILL_INTELLECT).
 */
const PROVINCE_SHORT_TO_FULL: Array<[string, string]> = [
  ['黑龙江', '黑龙江省'], ['内蒙古', '内蒙古自治区'],
  ['新疆', '新疆维吾尔自治区'], ['广西', '广西壮族自治区'], ['宁夏', '宁夏回族自治区'], ['西藏', '西藏自治区'],
  ['河北', '河北省'], ['山西', '山西省'], ['辽宁', '辽宁省'], ['吉林', '吉林省'], ['江苏', '江苏省'],
  ['浙江', '浙江省'], ['安徽', '安徽省'], ['福建', '福建省'], ['江西', '江西省'], ['山东', '山东省'],
  ['河南', '河南省'], ['湖北', '湖北省'], ['湖南', '湖南省'], ['广东', '广东省'], ['海南', '海南省'],
  ['四川', '四川省'], ['贵州', '贵州省'], ['云南', '云南省'], ['陕西', '陕西省'], ['甘肃', '甘肃省'],
  ['青海', '青海省'], ['台湾', '台湾省'],
];

export function parseChinaAddressParts(rawAddress: string): ChinaAddressParts {
  let rest = rawAddress.trim().replace(/\s+/g, '');
  let province = '';
  let city = '';
  let county = '';

  for (const muni of DIRECT_MUNICIPALITIES) {
    if (rest.startsWith(muni)) {
      const normalized = muni.endsWith('市') ? muni : `${muni}市`;
      province = normalized;
      city = normalized;
      rest = rest.slice(muni.length);
      if (rest.startsWith(normalized)) rest = rest.slice(normalized.length);
      break;
    }
  }

  if (!province) {
    const provMatch = rest.match(/^([\u4e00-\u9fff]{2,7}?(?:省|自治区|特别行政区))/);
    if (provMatch) {
      province = provMatch[1]!;
      rest = rest.slice(province.length);
    } else {
      for (const [shortName, fullName] of PROVINCE_SHORT_TO_FULL) {
        if (rest.startsWith(shortName)) {
          province = fullName;
          rest = rest.slice(shortName.length);
          break;
        }
      }
    }
  }

  if (!city) {
    const cityMatch = rest.match(/^([\u4e00-\u9fff]{2,8}?(?:市|自治州|地区|盟))/);
    if (cityMatch) {
      city = cityMatch[1]!;
      rest = rest.slice(city.length);
      if (!province && CITY_TO_PROVINCE[city]) {
        province = CITY_TO_PROVINCE[city]!;
      }
    }
  }

  const countyMatch = rest.match(/^([\u4e00-\u9fff]{2,8}?(?:区|县|市|旗))/);
  if (countyMatch) {
    county = countyMatch[1]!;
    rest = rest.slice(county.length);
  }

  return {
    province: province || city || '广东省',
    city: city || province || '深圳市',
    county: county || '市辖区',
    location: rest || rawAddress.trim(),
  };
}

export const YUNYANG_TAG_TO_CARRIER: Record<number, { code: string; name: string }> = {
  1: { code: 'jd', name: '京东物流' },
  2: { code: 'deppon', name: '德邦快递' },
  3: { code: 'yto', name: '圆通速递' },
  4: { code: 'sto', name: '申通快递' },
  5: { code: 'jt', name: '极兔速递' },
  6: { code: 'sf', name: '顺丰速运' },
  7: { code: 'zto', name: '中通快递' },
  8: { code: 'yunda', name: '韵达快递' },
  9: { code: 'kuayue', name: '跨越速运' },
  24: { code: 'cainiao', name: '菜鸟裹裹' },
  25: { code: 'ems', name: 'EMS邮政' },
};

export const YUNYANG_CARRIER_TO_SUBTAG: Record<string, string> = {
  sf: '顺丰',
  jd: '京东',
  yunda: '韵达',
  yto: '圆通',
  zto: '中通',
  sto: '申通',
  jt: '极兔',
  deppon: '德邦',
  cainiao: '菜鸟',
  ems: 'EMS',
};

export function signYunyang(appid: string, requestId: string, timeStamp: string, secretKey: string): string {
  return md5Hex(`${appid}${requestId}${timeStamp}${secretKey}`);
}

export interface YunyangConfig {
  appId: string;
  appKey: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
}

export class YunyangNativeProvider {
  private readonly apiBase: string;

  constructor(
    private readonly config: YunyangConfig,
    private readonly fetchImpl: FetchLike = (...args) => fetch(...args),
    private readonly clock = Date.now,
  ) {
    this.apiBase = (config.apiBaseUrl ?? 'https://api.yunyangwl.com').replace(/\/+$/, '');
  }

  private async invoke(serviceCode: string, content: JsonObject, mutation: boolean): Promise<JsonObject> {
    const appid = requiredString(this.config.appId, 'yunyang.appId');
    const appKey = requiredString(this.config.appKey, 'yunyang.appKey');
    const timeStamp = String(this.clock());
    const requestId = crypto.randomUUID().replace(/-/g, '');
    const sign = signYunyang(appid, requestId, timeStamp, appKey);
    const timeout = timeoutSignal(this.config.timeoutMs ?? 20_000);
    try {
      const response = await this.fetchImpl(`${this.apiBase}/api/wuliu/openService`, {
        method: 'POST',
        headers: { 'content-type': 'application/json; charset=UTF-8' },
        body: JSON.stringify({ serviceCode, timeStamp, requestId, appid, sign, content }),
        signal: timeout.signal,
      });
      const parsed = await responseJson(response, 'Yunyang', mutation);
      const code = String(parsed.code ?? '');
      if (code !== '1') {
        throw new ShippingProviderError(
          stringValue(parsed.message) ?? stringValue(parsed.error) ?? 'Yunyang request rejected',
          code || 'YUNYANG_ERROR',
          false,
          false,
          parsed,
        );
      }
      return parsed;
    } catch (error) {
      if (error instanceof ShippingProviderError) throw error;
      throw new ShippingProviderError(
        error instanceof Error ? error.message : 'Yunyang network request failed',
        'PROVIDER_NETWORK_ERROR',
        !mutation,
        mutation,
      );
    } finally {
      timeout.clear();
    }
  }

  checkChannels(content: JsonObject): Promise<JsonObject> {
    return this.invoke('CHECK_CHANNEL_INTELLECT', content, false);
  }

  addBill(content: JsonObject): Promise<JsonObject> {
    return this.invoke('ADD_BILL_INTELLECT', content, true);
  }

  cancelBill(content: JsonObject): Promise<JsonObject> {
    return this.invoke('CANCEL', content, true);
  }
}
