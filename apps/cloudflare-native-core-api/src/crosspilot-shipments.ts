import { authenticateNativeUser, type NativeAuthEnv } from './auth';

const carriers = ['顺丰', '圆通', '中通', '申通', '韵达', '百世', 'EMS', '京东', '德邦', '极兔'];
function reply(status: number, result: unknown = {}) {
  return Response.json(result, { status, headers: { 'cache-control': 'private, no-store' } });
}
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 160;
const fields = 'request_id AS id,store_id AS store,order_ref AS "order",line_ref AS sub,carrier,tracking,state';

export async function shipmentRequests(req: Request, env: NativeAuthEnv & { DB: D1Database }) {
  if (req.method !== 'POST') return reply(405);
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json') return reply(415);
  if (Number(req.headers.get('content-length')) > 4096) return reply(413);
  const user = await authenticateNativeUser(req, env);
  if (!user) return reply(401);
  const raw = await req.json<Record<string, unknown>>().catch(() => null);
  if (!raw || typeof raw !== 'object') return reply(400);
  const { action, store, order, sub, carrier, tracking, id, device, state } = raw;
  const owner = user.id,
    now = Date.now();
  if (action === 'queue' || action === 'cancel') {
    if (
      req.headers.get('sec-fetch-site') !== 'same-origin' ||
      req.headers.get('x-crosspilot-action') !== 'shipment' ||
      !req.headers.get('cookie') ||
      req.headers.has('authorization')
    )
      return reply(403);
    if (action === 'cancel') {
      if (!text(id)) return reply(400);
      const row = await env.DB.prepare(
        "DELETE FROM crosspilot_shipment_requests WHERE owner_id=? AND request_id=? AND state='queued' RETURNING request_id",
      )
        .bind(owner, id)
        .first();
      return reply(row ? 200 : 409);
    }
    if (
      !text(store) ||
      !text(order) ||
      typeof sub !== 'string' ||
      sub.length > 160 ||
      !text(carrier) ||
      !carriers.includes(carrier) ||
      !text(tracking) ||
      !/^[a-zA-Z0-9-]{6,24}$/.test(tracking)
    )
      return reply(400);
    // Only a current paid, unsplit order uploaded by a capable device can be requested.
    const row = await env.DB.prepare(
      `INSERT INTO crosspilot_shipment_requests
      (owner_id,store_id,order_ref,line_ref,request_id,carrier,tracking,state,updated_at)
      SELECT owner_id,store_id,order_ref,line_ref,?5,?6,?7,'queued',?8
      FROM crosspilot_account_orders WHERE owner_id=?1 AND store_id=?2 AND order_ref=?3 AND line_ref=?4
      AND json_extract(payload,'$.status')='paid' AND json_extract(payload,'$.writeback')=1
      AND (SELECT COUNT(*) FROM crosspilot_account_orders WHERE owner_id=?1 AND store_id=?2 AND order_ref=?3)=1
      AND NOT EXISTS(SELECT 1 FROM crosspilot_pickups WHERE owner_id=?1 AND store_id=?2 AND order_ref=?3
        AND state NOT IN ('rejected','cancelled') AND NOT (state='issued' AND tracking=?7 AND carrier=?6))
      ON CONFLICT(owner_id,store_id,order_ref) DO UPDATE SET request_id=excluded.request_id,
      carrier=excluded.carrier,tracking=excluded.tracking,state='queued',device=NULL,updated_at=excluded.updated_at
      WHERE crosspilot_shipment_requests.state='failed' RETURNING request_id AS id`,
    )
      .bind(owner, store, order, sub, crypto.randomUUID(), carrier, tracking.toUpperCase(), now)
      .first();
    return row ? reply(201, row) : reply(409);
  }
  if (
    !req.headers.get('authorization')?.startsWith('Bearer ') ||
    req.headers.has('origin') ||
    req.headers.has('cookie') ||
    !text(device)
  )
    return reply(403);
  if (action === 'poll' && text(store)) {
    const after = raw.after ?? '';
    if (typeof after !== 'string' || after.length > 160) return reply(400);
    const { results } = await env.DB.prepare(
      `SELECT ${fields} FROM crosspilot_shipment_requests
      WHERE owner_id=? AND store_id=? AND (state='queued' OR (device=? AND state IN ('claimed','verifying')))
      AND request_id>? ORDER BY request_id LIMIT 51`,
    )
      .bind(owner, store, device, after)
      .all();
    return reply(200, { account: owner, requests: results.slice(0, 50), more: results.length > 50 });
  }
  if (!text(id)) return reply(400);
  if (action === 'claim') {
    const row = await env.DB.prepare(
      `UPDATE crosspilot_shipment_requests SET state='claimed',device=?,updated_at=?
      WHERE owner_id=? AND request_id=? AND state='queued' RETURNING request_id AS id`,
    )
      .bind(device, now, owner, id)
      .first();
    return row ? reply(200, row) : reply(409);
  }
  if (action === 'result' && text(state) && ['success', 'failed', 'verifying', 'unsent'].includes(state)) {
    const row = await env.DB.prepare(
      `UPDATE crosspilot_shipment_requests SET state=CASE WHEN ?1='unsent' THEN 'failed' ELSE ?1 END,updated_at=?2
      WHERE owner_id=?3 AND request_id=?4 AND device=?5 AND (state='claimed' OR state=?1 OR (state='verifying' AND ?1 IN ('success','unsent')))
      RETURNING request_id AS id`,
    )
      .bind(state, now, owner, id, device)
      .first();
    return row ? reply(200, row) : reply(409);
  }
  return reply(400);
}
