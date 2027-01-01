import { authenticateNativeUser, type NativeAuthEnv } from './auth';

function reply(status: number, body: unknown) {
  return Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || !value || Array.isArray(value)) throw Error();
  return value as Record<string, unknown>;
}

function field(value: unknown, limit = 160, required = false): string {
  if (value == null && !required) return '';
  if (typeof value !== 'string' || value.length > limit || (required && !value.trim())) throw Error();
  return value.trim();
}

function item(value: unknown) {
  const data = record(value);
  const quantity = data.quantity ?? null;
  if (quantity !== null && (typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 1)) throw Error();
  let image = '';
  if (data.image) {
    const url = new URL(field(data.image, 2048));
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /(^|\.)(alicdn\.com|taobaocdn\.com|pddpic\.com)$/.test(url.hostname)) image = url.href;
  }
  return { title: field(data.title, 500), variant: field(data.variant, 500), code: field(data.code), image, quantity };
}

function parseOrder(raw: unknown) {
  const data = record(raw);
  const amount = data.amount;
  if (amount !== null && (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0 || amount > 1e12)) throw Error();
  const currency = field(data.currency, 3, true);
  const importedAt = field(data.importedAt, 50, true);
  if (!/^[A-Z]{3}$/.test(currency) || !Number.isFinite(Date.parse(importedAt))) throw Error();
  if (!Array.isArray(data.items) || data.items.length > 100) throw Error();
  const store = field(data.store, 160, true);
  const order = field(data.order, 160, true);
  const sub = field(data.sub);
  let waybill;
  if(data.waybill){
    const bill=record(data.waybill);
    if(data.status!=='shipped'&&data.status!=='completed') throw Error();
    waybill={carrier:field(bill.carrier,80,true),tracking:field(bill.tracking,64,true)};
  }
  const payload = JSON.stringify({ waybill, store, order, sub, currency, importedAt, amount, writeback: data.writeback === true,
    status: field(data.status, 40, true), items: data.items.map(item) });
  if (new TextEncoder().encode(payload).length > 32000) throw Error();
  return { store, order, sub, payload };
}

// Only customer snapshots. Never consult legacy records, create sales or trigger shipping.
export async function accountOrders(request: Request, env: NativeAuthEnv & { DB: D1Database }) {
  const write = request.method === 'POST';
  if (!write && request.method !== 'GET') return reply(405, {});
  if (write && (request.headers.has('cookie') || request.headers.has('origin') ||
    !request.headers.get('authorization')?.startsWith('Bearer '))) return reply(403, {});
  const user = await authenticateNativeUser(request, env);
  if (!user?.id) return reply(401, {});
  if (!write) {
    const offset = Number(new URL(request.url).searchParams.get('offset') ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0) return reply(400, {});
    const { results } = await env.DB.prepare(
      `SELECT o.payload,p.provider AS provider,p.state AS pickup_state,p.reference,p.tracking AS waybill,p.carrier AS courier,s.state,s.request_id,s.carrier,s.tracking FROM crosspilot_account_orders o
       LEFT JOIN crosspilot_shipment_requests s USING(owner_id,store_id,order_ref,line_ref)
       LEFT JOIN crosspilot_pickups p USING(owner_id,store_id,order_ref,line_ref)
       WHERE o.owner_id=?1 ORDER BY o.store_id,o.order_ref,o.line_ref LIMIT 51 OFFSET ?2`
    ).bind(user.id, offset).all<{payload:string;provider:string|null;pickup_state:string|null;reference:string;waybill:string|null;courier:string;state:string|null;request_id:string;carrier:string;tracking:string}>();
    return reply(200, { account: user.id, more: results.length > 50,
      orders: results.slice(0, 50).map(row => {
        const data = JSON.parse(row.payload);
        if(row.pickup_state)data.pickup={provider:row.provider,state:row.pickup_state,carrier:row.courier,tracking:row.waybill,reference:row.reference};
        if(row.state) data.shipment={id:row.request_id,state:row.state,carrier:row.carrier,tracking:row.tracking};
        if(row.state==='success' && data.status==='paid')data.status='shipped';
        return data;
      }) });
  }
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json') return reply(415, {});
  const length = Number(request.headers.get('content-length'));
  if (!Number.isSafeInteger(length) || length < 1 || length > 1000000) return reply(413, {});
  let rows: ReturnType<typeof parseOrder>[];
  try {
    const { orders } = record(await request.json());
    if (!Array.isArray(orders) || !orders.length || orders.length > 50) throw Error();
    rows = orders.map(parseOrder);
  } catch {
    return reply(400, {});
  }
  const sql = env.DB.prepare(
    'INSERT INTO crosspilot_account_orders(owner_id,store_id,order_ref,line_ref,payload) VALUES (?,?,?,?,?) ' +
    'ON CONFLICT(owner_id,store_id,order_ref,line_ref) DO UPDATE SET payload=excluded.payload'
  );
  await env.DB.batch(rows.map(row => sql.bind(user.id, row.store, row.order, row.sub, row.payload)));
  return reply(200, { account: user.id, accepted: rows.length });
}
