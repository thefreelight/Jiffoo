import { authenticateNativeUser } from './auth';
import { getNativePluginConfig, type PluginSettingsEnv } from './plugin-settings';
import { borderCallbackToken, buildBorderExtraFields, kuaidi100Settings } from './shipping';
import {
  Kuaidi100NativeProvider,
  ShippingProviderError,
  extractKuaidi100BorderOrderMeta,
  constantTimeTextEqual,
} from './shipping-providers';

type Env = PluginSettingsEnv & { PUBLIC_API_BASE_URL?: string; CROSSPILOT_PICKUP_USER_IDS?: string };
type Obj = Record<string, unknown>;
const carriers = new Map([
  ['顺丰', 'shunfeng'],
  ['中通', 'zhongtong'],
  ['圆通', 'yuantong'],
  ['申通', 'shentong'],
  ['韵达', 'yunda'],
  ['EMS', 'ems'],
]);
const path = '/api/v1/plugins/crosspilot/account/pickup';
const reply = (status: number, body: Obj = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });
function object(x: unknown): Obj {
  return x && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {};
}
function text(x: unknown, max = 160) {
  return typeof x === 'string' && x.length <= max && !/[\x00-\x1f]/.test(x) ? x.trim() : '';
}
function contact(input: unknown) {
  const p = object(input);
  const name = text(p.name, 40),
    mobile = text(p.mobile, 11),
    address = text(p.address, 180);
  if (!name || !/^1\d{10}$/.test(mobile) || address.length < 6 || address.includes('*')) return null;
  return { name, mobile, address };
}
function tracking(payload: Obj) {
  const data = object(payload.data);
  const value =
    extractKuaidi100BorderOrderMeta(payload).trackingNumber || text(data.waybillCode) || text(payload.waybillCode);
  return value && /^[A-Za-z0-9-]{6,24}$/.test(value) ? value.toUpperCase() : null;
}
async function reconcile(env: Env, ref: string, body: Obj) {
  const number = tracking(body),
    data = object(body.data);
  const task = text(data.taskId) || text(body.taskId) || null;
  const state = String(data.status ?? body.status ?? '');
  const cancelled = ['13', '99', '720'].includes(state);
  const phase = cancelled ? 'cancelled' : number ? 'issued' : 'waiting';
  const row = await env.DB.prepare(
    `UPDATE crosspilot_pickups SET state=?1,tracking=COALESCE(tracking,?2),
 provider_task=COALESCE(provider_task,?3),updated_at=?4 WHERE reference=?5
 AND (provider_task IS NULL OR ?3 IS NULL OR provider_task=?3)
 AND (tracking IS NULL OR ?2 IS NULL OR tracking=?2)
 AND (state IN ('submitting','waiting','uncertain') OR (state='issued' AND ?1='cancelled'))
 RETURNING state,tracking`,
  )
    .bind(phase, number, task, Date.now(), ref)
    .first();
  return (
    row ??
    (await env.DB.prepare('SELECT state,tracking FROM crosspilot_pickups WHERE reference=?').bind(ref).first())
  );
}
async function callback(req: Request, env: Env, url: URL) {
  const ref = url.searchParams.get('ref') ?? '',
    sig = url.searchParams.get('sig') ?? '';
  if (!/^[a-f0-9]{32}$/.test(ref) || sig.length !== 32) return reply(401);
  const settings = kuaidi100Settings((await getNativePluginConfig(env, 'shipping'))?.config ?? {});
  if (!settings.secret || !constantTimeTextEqual(await borderCallbackToken(settings.secret, ref), sig))
    return reply(401);
  const raw = await req.text();
  let event: Obj;
  try {
    const fields = new URLSearchParams(raw);
    const parsed = raw.trim().startsWith('{') ? object(JSON.parse(raw)) : { param: fields.get('param') };
    event = typeof parsed.param === 'string' ? object(JSON.parse(parsed.param)) : object(parsed.param ?? parsed);
  } catch {
    return reply(400);
  }
  const data = object(event.data);
  const echoed = text(data.thirdOrderId) || text(event.thirdOrderId);
  if (!Object.keys(event).length || (echoed && echoed !== ref)) return reply(400);
  const saved = await reconcile(env, ref, event);
  return saved ? reply(200, { result: true, returnCode: '200', message: 'accepted' }) : reply(404);
}

export async function accountPickup(req: Request, env: Env) {
  const url = new URL(req.url);
  if (req.method !== 'POST') return reply(405);
  if (Number(req.headers.get('content-length')) > 65536) return reply(413);
  if (url.pathname === path + '/callback') return callback(req, env, url);
  const browser =
    req.headers.get('sec-fetch-site') === 'same-origin' &&
    req.headers.get('x-crosspilot-action') === 'shipment' &&
    req.headers.has('cookie') &&
    !req.headers.has('authorization');
  const desktop =
    !req.headers.has('cookie') &&
    !req.headers.has('origin') &&
    req.headers.get('authorization')?.startsWith('Bearer ');
  if (!browser && !desktop) return reply(403);
  const user = await authenticateNativeUser(req, env);
  if (!user) return reply(401);
  // Never allow an arbitrary registration to spend the shared carrier account.
  if (
    !env.CROSSPILOT_PICKUP_USER_IDS?.split(',')
      .map((x) => x.trim())
      .includes(user.id)
  )
    return reply(403, { code: 'NOT_AUTHORIZED' });
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json') return reply(415);
  const input = object(await req.json().catch(() => null));
  const store = text(input.store),
    order = text(input.order),
    sub = text(input.sub),
    carrier = text(input.carrier, 12);
  const sender = contact(input.sender),
    receiver = contact(input.receiver),
    cargo = text(input.cargo, 40),
    weight = input.weight;
  const code = carriers.get(carrier);
  if (
    !store ||
    !order ||
    typeof input.sub !== 'string' ||
    sub !== input.sub ||
    !code ||
    !sender ||
    !receiver ||
    !cargo ||
    typeof weight !== 'number' ||
    !Number.isFinite(weight) ||
    weight < 0.01 ||
    weight > 50 ||
    input.confirm !== true
  )
    return reply(400);
  const plugin = await getNativePluginConfig(env, 'shipping');
  const settings = kuaidi100Settings(plugin?.config ?? {});
  const api = env.PUBLIC_API_BASE_URL;
  if (
    !plugin?.enabled ||
    !settings.enabled ||
    !settings.key ||
    !settings.secret ||
    settings.environment !== 'live' ||
    !api ||
    !api.startsWith('https://') ||
    (settings.pollBaseUrl && !settings.pollBaseUrl.startsWith('https://'))
  )
    return reply(503, { code: 'NOT_CONFIGURED' });
  const ref = crypto.randomUUID().replaceAll('-', '');
  const cb = new URL(path + '/callback', api);
  cb.searchParams.set('ref', ref);
  cb.searchParams.set('sig', await borderCallbackToken(settings.secret, ref));
  const provider = new Kuaidi100NativeProvider({
    key: settings.key,
    secret: settings.secret,
    environment: 'live',
    ...(settings.pollBaseUrl ? { pollBaseUrl: settings.pollBaseUrl } : {}),
  });
  const reserved = await env.DB.prepare(
    `INSERT INTO crosspilot_pickups(owner_id,store_id,order_ref,line_ref,reference,carrier,state,updated_at)
 SELECT owner_id,store_id,order_ref,line_ref,?5,?6,'submitting',?7 FROM crosspilot_account_orders
 WHERE owner_id=?1 AND store_id=?2 AND order_ref=?3 AND line_ref=?4
 AND json_extract(payload,'$.status')='paid' AND json_extract(payload,'$.writeback')=1
 AND (SELECT COUNT(*) FROM crosspilot_account_orders WHERE owner_id=?1 AND store_id=?2 AND order_ref=?3)=1
 AND NOT EXISTS(SELECT 1 FROM crosspilot_shipment_requests WHERE owner_id=?1 AND store_id=?2 AND order_ref=?3)
 ON CONFLICT(owner_id,store_id,order_ref) DO UPDATE SET state='submitting',reference=excluded.reference,
 carrier=excluded.carrier,provider_task=NULL,tracking=NULL,updated_at=excluded.updated_at
 WHERE crosspilot_pickups.state='rejected' RETURNING reference`,
  )
    .bind(user.id, store, order, sub, ref, carrier, Date.now())
    .first();
  if (!reserved) return reply(409, { code: 'CHECK_ORDER' });
  let response: Obj;
  try {
    response = await provider.createPickup({
      kuaidicom: code,
      thirdOrderId: ref,
      callBackUrl: cb.href,
      sendManName: sender.name,
      sendManMobile: sender.mobile,
      sendManPrintAddr: sender.address,
      recManName: receiver.name,
      recManMobile: receiver.mobile,
      recManPrintAddr: receiver.address,
      cargo,
      weight: String(weight),
      count: 1,
      payment: 'SHIPPER',
      ...buildBorderExtraFields(code, {}, weight),
    });
  } catch (e) {
    const state =
      e instanceof ShippingProviderError &&
      !e.outcomeUnknown &&
      !e.retryable &&
      object(e.response).result === false
        ? 'rejected'
        : 'uncertain';
    await env.DB.prepare(
      "UPDATE crosspilot_pickups SET state=?,updated_at=? WHERE reference=? AND state='submitting'",
    )
      .bind(state, Date.now(), ref)
      .run();
    return reply(202, { state, reference: ref });
  }
  const saved = await reconcile(env, ref, response);
  return reply(202, { ...saved, reference: ref });
}
