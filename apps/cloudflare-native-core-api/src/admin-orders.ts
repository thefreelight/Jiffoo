import { type NativeAuthEnv } from './auth';
import { ADMIN_PERMISSIONS } from '../../../packages/shared/src/domain/rbac';
import { orderKindOf, parseOrderCreatedRange, parseOrderKind, parseOrderStatuses } from '../../../packages/shared/src/domain/orders';
import { requireAdminPermission } from './admin-access';
import { attachShipments, upsertSupplierShipment } from './shipments';
import { processBossPaidOrder } from './boss-orders';
import { attachOrderNumbers, type OrderNumberEnv } from './order-numbers';
import { enqueueShipmentEmail } from './mail-outbox';

type AdminOrderEnv = NativeAuthEnv & OrderNumberEnv
interface AdminOrderRow { id: string; status: string; payload: string; source_updated_at: string; order_number: string | null; imported_at: string }
interface AdminCustomerRow { id: string; email: string; username: string | null; avatar: string | null }
type ProxyRequest = (request: Request) => Promise<Response>;
type AdminOrder = Record<string, unknown>;

function response(data: unknown): Response {
  return Response.json({ success: true, data }, { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
}

function integer(value: string | null, fallback: number, max: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, max) : fallback;
}

// Admin list/detail projection: the page renders per-order item chips, so
// expose the count plus a small summary instead of demo placeholders.
function applyItemsSummary(order: AdminOrder): void {
  const items = Array.isArray(order.items) ? order.items as Array<Record<string, unknown>> : [];
  order.itemsCount = items.length;
  order.itemsSummary = items.slice(0, 3).map((item) => ({
    name: typeof item.productName === 'string' ? item.productName : null,
    quantity: Number(item.quantity ?? 1) || 1,
  }));
}

/**
 * How this order fulfills itself: BOSS eSIM orders self-provision on
 * payment (hook-driven), physical goods need the manual ship flow, and
 * other digital items need neither. The admin console gates the ship
 * button and the eSIM redeliver action on this.
 */
function applyFulfillmentKind(order: AdminOrder): void {
  const items = Array.isArray(order.items) ? order.items as Array<Record<string, unknown>> : [];
  if (items.some((item) => typeof item.productId === 'string' && item.productId.startsWith('boss-'))) {
    order.fulfillmentKind = 'esim';
    return;
  }
  const physical = items.some((item) => item.productKind === 'goods' || item.productKind === 'consumable');
  order.fulfillmentKind = physical ? 'shipping' : 'digital';
}

interface BossFulfillmentRow {
  status: string;
  boss_order_no: string | null;
  error: string | null;
  payload_json: string | null;
  updated_at: string;
}

function esimFulfillmentFromLine(line: BossFulfillmentRow | undefined): Record<string, unknown> {
  if (!line) return { status: 'pending', bossOrderNo: null, upstreamStatus: null, upstreamMsg: null, error: null, updatedAt: null };
  let record: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(line.payload_json ?? '') as Record<string, unknown>;
    if (parsed && typeof parsed === 'object') record = parsed;
  } catch {
    record = {};
  }
  const read = (source: unknown, keys: string[]): string => {
    if (!source || typeof source !== 'object') return '';
    for (const key of keys) {
      const value = (source as Record<string, unknown>)[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return '';
  };
  const sources = [record.lastStatusRecord, record.bossOrder];
  const upstreamStatus = sources.map((s) => read(s, ['upstreamStatus', 'upstream_status'])).find(Boolean) || '';
  const upstreamMsg = sources.map((s) => read(s, ['upstreamMsg', 'upstream_msg'])).find(Boolean) || '';
  return {
    status: line.status,
    bossOrderNo: line.boss_order_no,
    upstreamStatus: upstreamStatus || null,
    upstreamMsg: upstreamMsg || null,
    error: line.error,
    updatedAt: line.updated_at,
  };
}

// Detail projection: surface the automated BOSS fulfillment facts so the
// admin sees provisioning state instead of a shipping block.
async function attachEsimFulfillment(db: D1Database, order: AdminOrder): Promise<void> {
  if (order.fulfillmentKind !== 'esim') return;
  const line = await db.prepare(
    'SELECT status, boss_order_no, error, payload_json, updated_at FROM native_boss_order_lines WHERE order_id = ?1 ORDER BY id',
  ).bind(String(order.id)).first<BossFulfillmentRow>();
  order.esimFulfillment = esimFulfillmentFromLine(line ?? undefined);
}

// List projection: one batched lookup for the page's eSIM orders.
async function attachEsimFulfillmentBatch(db: D1Database, orders: AdminOrder[]): Promise<void> {
  const esimOrders = orders.filter((order) => order.fulfillmentKind === 'esim');
  if (esimOrders.length === 0) return;
  const ids = esimOrders.map((order) => String(order.id));
  const placeholders = ids.map((_, index) => `?${index + 1}`).join(',');
  const rows = await db.prepare(
    `SELECT order_id, status, boss_order_no, error, payload_json, updated_at FROM native_boss_order_lines WHERE order_id IN (${placeholders}) ORDER BY id`,
  ).bind(...ids).all<BossFulfillmentRow & { order_id: string }>();
  const byOrder = new Map<string, BossFulfillmentRow>();
  for (const row of rows.results) {
    const existing = byOrder.get(row.order_id);
    if (!existing) byOrder.set(row.order_id, row);
  }
  for (const order of esimOrders) {
    order.esimFulfillment = esimFulfillmentFromLine(byOrder.get(String(order.id)));
  }
}

// What an order is for the store's figures, read off its payment record: a
// sale, unless an administrator marked it a gift or a test. It is on every order
// an administrator reads, which is also how the console tells that this core
// can mark orders at all.
async function attachOrderKinds(db: D1Database, orders: AdminOrder[]): Promise<void> {
  const ids = Array.from(new Set(orders.flatMap((order) => (typeof order.id === 'string' ? [order.id] : []))));
  if (ids.length === 0) return;
  // A page holds a hundred orders at most, which is also the most one statement may bind here.
  const placeholders = ids.map((_, index) => `?${index + 1}`).join(',');
  const rows = await db.prepare(`SELECT order_id, order_kind FROM native_order_metadata WHERE order_id IN (${placeholders})`)
    .bind(...ids).all<{ order_id: string; order_kind: string | null }>();
  const kinds = new Map(rows.results.map((row) => [row.order_id, orderKindOf(row.order_kind)]));
  for (const order of orders) {
    if (typeof order.id === 'string') order.kind = kinds.get(order.id) ?? 'normal';
  }
}

interface KindChangeRow { from_status: string | null; to_status: string | null; payload: string | null; created_at: string; username: string | null; email: string | null }

function kindChangeNote(payload: string | null): string | null {
  if (!payload) return null;
  try {
    const note = (JSON.parse(payload) as { note?: unknown }).note;
    return typeof note === 'string' && note ? note : null;
  } catch {
    return null;
  }
}

// Who marked an order, when, from what to what: the audit rows of the kind, newest first. The time
// is kept to the millisecond, so two changes can share one: they keep the order they were written in.
async function attachKindHistory(db: D1Database, order: AdminOrder): Promise<void> {
  if (typeof order.id !== 'string') return;
  const rows = await db.prepare(
    `SELECT a.from_status, a.to_status, a.payload, a.created_at, u.username, u.email
     FROM native_order_audit a LEFT JOIN native_users u ON u.id = a.actor_id
     WHERE a.order_id = ?1 AND a.action = 'order.kind.set'
     ORDER BY a.created_at DESC, a.rowid DESC LIMIT 50`,
  ).bind(order.id).all<KindChangeRow>();
  order.kindHistory = rows.results.map((row) => ({
    from: orderKindOf(row.from_status),
    to: orderKindOf(row.to_status),
    note: kindChangeNote(row.payload),
    at: row.created_at,
    by: row.username || row.email ? { username: row.username, email: row.email } : null,
  }));
}

/** One order as the console reads it; null when there is no such order. */
async function readAdminOrder(env: AdminOrderEnv, orderId: string): Promise<AdminOrder | null> {
  const row = await env.DB.prepare('SELECT id, payload, order_number, imported_at FROM native_order_snapshots WHERE id = ?1')
    .bind(orderId).first<AdminOrderRow>();
  if (!row) return null;
  let parsed: AdminOrder;
  try { parsed = JSON.parse(row.payload) as AdminOrder; } catch { return null; }
  const order = await attachCustomer(env.DB, await attachShipments(env.DB, parsed));
  await attachOrderNumbers(env, [row], [order]);
  applyShippingAddressDisplay(order);
  applyItemsSummary(order);
  applyFulfillmentKind(order);
  await attachEsimFulfillment(env.DB, order);
  await attachOrderKinds(env.DB, [order]);
  await attachKindHistory(env.DB, order);
  return order;
}

// The admin order page renders shippingAddress.recipientName/street/zipCode,
// but the checkout payload stores name/line1/postalCode. Alias the display
// names on the response (payload keeps the checkout shape on disk).
function applyShippingAddressDisplay(order: AdminOrder): void {
  const addr = order.shippingAddress;
  if (!addr || typeof addr !== 'object' || Array.isArray(addr)) return;
  const source = addr as Record<string, unknown>;
  order.shippingAddress = {
    ...source,
    recipientName: source.recipientName ?? source.name,
    street: source.street ?? source.line1,
    street2: source.street2 ?? source.line2,
    zipCode: source.zipCode ?? source.postalCode,
  };
}

function applyCustomer(order: AdminOrder, user: AdminCustomerRow | null): void {
  if (order.customer && typeof order.customer === 'object') return;
  const payloadEmail = typeof order.customerEmail === 'string' ? order.customerEmail : null;
  order.customer = {
    id: user?.id ?? (typeof order.userId === 'string' ? order.userId : null),
    email: user?.email ?? payloadEmail,
    username: user?.username ?? null,
    ...(user?.avatar ? { avatar: user.avatar } : {}),
  };
}

// Native checkout payloads carry only a top-level customerEmail; the admin
// console (and the upstream API it mirrors) expects a nested customer object.
async function attachCustomer(db: D1Database, order: AdminOrder): Promise<AdminOrder> {
  if (order.customer && typeof order.customer === 'object') return order;
  const userId = typeof order.userId === 'string' ? order.userId : null;
  const user = userId
    ? await db.prepare('SELECT id, email, username, avatar FROM native_users WHERE id = ?1').bind(userId).first<AdminCustomerRow>()
    : null;
  applyCustomer(order, user ?? null);
  return order;
}

async function attachCustomers(db: D1Database, orders: AdminOrder[]): Promise<void> {
  const pending = orders.filter((order) => !(order.customer && typeof order.customer === 'object'));
  const ids = Array.from(new Set(
    pending
      .map((order) => (typeof order.userId === 'string' ? order.userId : null))
      .filter((userId): userId is string => userId !== null),
  ));
  const byId = new Map<string, AdminCustomerRow>();
  if (ids.length > 0) {
    const placeholders = ids.map((_, index) => `?${index + 1}`).join(',');
    const rows = await db.prepare(
      `SELECT id, email, username, avatar FROM native_users WHERE id IN (${placeholders})`,
    ).bind(...ids).all<AdminCustomerRow>();
    for (const row of rows.results) byId.set(row.id, row);
  }
  for (const order of pending) {
    const userId = typeof order.userId === 'string' ? order.userId : null;
    applyCustomer(order, userId ? byId.get(userId) ?? null : null);
  }
}

export async function tryNativeAdminOrders(request: Request, env: AdminOrderEnv, _proxy: ProxyRequest): Promise<Response | null> {
  const url = new URL(request.url);
  const isShipPost = /^\/api\/v1\/admin\/orders\/[^/]+\/ship$/.test(url.pathname) && request.method === 'POST';
  const isRedeliverPost = /^\/api\/v1\/admin\/orders\/[^/]+\/esim\/redeliver$/.test(url.pathname) && request.method === 'POST';
  const isFulfillPost = /^\/api\/v1\/admin\/orders\/[^/]+\/fulfill$/.test(url.pathname) && request.method === 'POST';
  const isKindPut = /^\/api\/v1\/admin\/orders\/[^/]+\/kind$/.test(url.pathname) && request.method === 'PUT';
  if (request.method !== 'GET' && !isShipPost && !isRedeliverPost && !isFulfillPost && !isKindPut) return null;
  if (!/^\/api\/v1\/admin\/orders(?:\/[^/]+(?:\/(?:ship|esim\/redeliver|fulfill|kind))?)?$/.test(url.pathname)) return null;
  const fulfillMatch = isFulfillPost ? url.pathname.match(/^\/api\/v1\/admin\/orders\/([^/]+)\/fulfill$/) : null;
  const kindMatch = isKindPut ? url.pathname.match(/^\/api\/v1\/admin\/orders\/([^/]+)\/kind$/) : null;
  const gate = await requireAdminPermission(request, env, fulfillMatch || kindMatch ? ADMIN_PERMISSIONS.ORDERS_WRITE : ADMIN_PERMISSIONS.ORDERS_READ);
  if (!gate.ok) return gate.response;
  const admin = gate.admin;

  // Manual fulfilment by an administrator, for any order that has not been
  // cancelled — paid or not. The payment hook, the outbox and the redeliver
  // path above only ever serve a paid order; this is the deliberate, audited
  // exception for an order that is issued without a payment (a reviewer's
  // sample, a replacement). It routes by what the order holds: a BOSS eSIM
  // line is ordered upstream, physical goods take a carrier shipment, and
  // every call records the note, the actor and the before/after status.
  if (fulfillMatch) {
    const orderId = decodeURIComponent(fulfillMatch[1]!);
    const body = await request.json<Record<string, unknown>>().catch(() => null);
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 500) : '';
    const row = await env.DB.prepare('SELECT payload, user_id FROM native_order_snapshots WHERE id = ?1').bind(orderId).first<{ payload: string; user_id: string }>();
    if (!row) {
      return Response.json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found' } }, { status: 404, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    let order: Record<string, unknown>;
    try { order = JSON.parse(row.payload) as Record<string, unknown>; } catch {
      return Response.json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found' } }, { status: 404, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    const fromStatus = String(order.status ?? '');
    if (fromStatus === 'CANCELLED') {
      return Response.json({ success: false, error: { code: 'ORDER_CANCELLED', message: 'Cancelled orders cannot be fulfilled' } }, { status: 409, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    const items = Array.isArray(order.items) ? order.items as Array<Record<string, unknown>> : [];
    const isEsim = items.some((item) => typeof item.productId === 'string' && item.productId.startsWith('boss-'));
    const hasPhysical = items.some((item) => item.productKind === 'goods' || item.productKind === 'consumable');
    const now = new Date().toISOString();
    const audit = (toStatus: string, payload: Record<string, unknown>) => env.DB.prepare(
      `INSERT INTO native_order_audit (id, order_id, actor_id, action, from_status, to_status, payload, created_at)
       VALUES (?1, ?2, ?3, 'order.fulfill', ?4, ?5, ?6, ?7)`,
    ).bind(crypto.randomUUID(), orderId, admin.id, fromStatus, toStatus, JSON.stringify(payload), now);

    if (isEsim) {
      // Order the eSIM upstream. The order moves to PROCESSING so the status
      // sweep advances it to DELIVERED once provisioning completes; its
      // payment record is left exactly as it was.
      let result: Awaited<ReturnType<typeof processBossPaidOrder>>;
      try {
        result = await processBossPaidOrder(env, orderId, `admin-fulfill-${crypto.randomUUID()}`, { manual: true });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code = message.includes('UNVERIFIED') ? 'ESIM_UNVERIFIED' : message.includes('NOT_ELIGIBLE') ? 'NOT_ESIM_ORDER' : 'FULFILL_FAILED';
        return Response.json({ success: false, error: { code, message } }, { status: 409, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
      }
      order.status = 'PROCESSING';
      order.updatedAt = now;
      order.adminNote = note || order.adminNote;
      await env.DB.batch([
        env.DB.prepare('UPDATE native_order_snapshots SET status = ?, payload = ?, source_updated_at = ? WHERE id = ?')
          .bind('PROCESSING', JSON.stringify(order), now, orderId),
        audit('PROCESSING', { kind: 'esim', note, placed: result.placed, manual: true, unpaid: String(order.paymentStatus ?? '') !== 'PAID' }),
      ]);
      const refreshed = await attachCustomer(env.DB, await attachShipments(env.DB, order));
      applyShippingAddressDisplay(refreshed);
      applyItemsSummary(refreshed);
      applyFulfillmentKind(refreshed);
      await attachEsimFulfillment(env.DB, refreshed);
      return response(refreshed);
    }

    if (!hasPhysical) {
      return Response.json({ success: false, error: { code: 'DIGITAL_NO_SHIPMENT', message: 'Digital orders deliver without a carrier shipment' } }, { status: 409, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    const carrier = typeof body?.carrier === 'string' ? body.carrier.trim() : '';
    const trackingNumber = typeof body?.trackingNumber === 'string' ? body.trackingNumber.trim() : '';
    if (!trackingNumber || !carrier) {
      return Response.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'carrier and trackingNumber are required' } }, { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    const shipTo = order.shippingAddress as Record<string, unknown> | null | undefined;
    const country = shipTo && typeof shipTo === 'object' ? String((shipTo as Record<string, unknown>).country ?? '') : '';
    const scope = body?.scope === 'international' || body?.scope === 'domestic' ? String(body.scope) : country.toUpperCase() === 'CN' ? 'domestic' : 'international';
    const trackingUrl = typeof body?.trackingUrl === 'string' && body.trackingUrl.trim() ? body.trackingUrl.trim() : null;
    const created = await upsertSupplierShipment(env.DB, {
      orderId, carrierName: carrier,
      carrierCode: typeof body?.carrierCode === 'string' && body.carrierCode.trim() ? body.carrierCode.trim() : scope,
      trackingNumber, trackingUrl, status: 'SHIPPED',
    });
    if (!created) {
      return Response.json({ success: false, error: { code: 'SHIPMENT_FAILED', message: 'Shipment could not be recorded' } }, { status: 500, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    Object.assign(order, { status: 'SHIPPED', updatedAt: now });
    order.adminNote = note || order.adminNote;
    await env.DB.batch([
      env.DB.prepare('UPDATE native_order_snapshots SET status = ?, payload = ?, source_updated_at = ? WHERE id = ?')
        .bind('SHIPPED', JSON.stringify(order), now, orderId),
      audit('SHIPPED', { kind: 'shipping', note, carrier, trackingNumber, scope, manual: true, unpaid: String(order.paymentStatus ?? '') !== 'PAID' }),
      env.DB.prepare(
        `INSERT INTO native_bokmoo_notifications (id, user_id, type, title, body, metadata_json, created_at)
         VALUES (?1, ?2, 'order', ?3, ?4, ?5, ?6)`,
      ).bind(crypto.randomUUID(), row.user_id, 'Order shipped',
        `Order ${orderId} has shipped via ${carrier}. Tracking: ${trackingNumber}${trackingUrl ? ` (${trackingUrl})` : ''}`,
        JSON.stringify({ orderId, trackingNumber, carrier, scope, provider: 'manual' }), now),
    ]);
    // The customer hears it from us by mail as well; the shipment's own key keeps a
    // re-submit of the same shipment from sending it twice.
    await enqueueShipmentEmail(env, { orderId, shipmentId: created, status: 'SHIPPED', carrier, trackingNumber, trackingUrl });
    const refreshed = await attachCustomer(env.DB, await attachShipments(env.DB, order));
    applyShippingAddressDisplay(refreshed);
    applyItemsSummary(refreshed);
    return response(refreshed);
  }
  // What an order is for the store's figures: a sale, a gift or a test. An
  // administrator sets it and every change is audited. A gift or a test takes
  // the order's commission with it, the way a full refund does. Nothing else
  // about the order moves: not its payment, its status, its fulfilment or its stock.
  if (kindMatch) {
    const orderId = decodeURIComponent(kindMatch[1]!);
    const headers = { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' };
    const body = await request.json<{ kind?: unknown; note?: unknown }>().catch(() => null);
    const kind = parseOrderKind(body?.kind);
    if (!kind) {
      return Response.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'kind must be one of: normal, gift, test' } }, { status: 400, headers });
    }
    const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 500) : '';
    const record = await env.DB.prepare(
      'SELECT m.order_kind FROM native_order_metadata m JOIN native_order_snapshots s ON s.id = m.order_id WHERE m.order_id = ?1',
    ).bind(orderId).first<{ order_kind: string | null }>();
    if (!record) {
      // No such order — or one that never got a payment record. The latter has paid nothing,
      // so it is not a sale whatever it is called, and there is nothing on it to mark.
      const exists = await env.DB.prepare('SELECT 1 FROM native_order_snapshots WHERE id = ?1').bind(orderId).first();
      const missing = exists === null;
      return Response.json({
        success: false,
        error: {
          code: missing ? 'NOT_FOUND' : 'ORDER_HAS_NO_PAYMENT_RECORD',
          message: missing ? 'Order not found' : 'This order has no payment record: it is not counted as a sale, and cannot be marked',
        },
      }, { status: missing ? 404 : 409, headers });
    }
    const current = orderKindOf(record.order_kind);
    // The kind an order already has changes nothing, and is written down as nothing.
    if (current === kind) return response(await readAdminOrder(env, orderId));
    const now = new Date().toISOString();
    const statements: D1PreparedStatement[] = [
      env.DB.prepare('UPDATE native_order_metadata SET order_kind = ?1 WHERE order_id = ?2').bind(kind, orderId),
      env.DB.prepare(`INSERT INTO native_order_audit (id, order_id, actor_id, action, from_status, to_status, payload, created_at)
       VALUES (?1, ?2, ?3, 'order.kind.set', ?4, ?5, ?6, ?7)`)
        .bind(crypto.randomUUID(), orderId, admin.id, current, kind, JSON.stringify({ note }), now),
    ];
    if (kind !== 'normal') {
      // As a full refund does: a commission still waiting to be paid out goes back, one already paid is not
      // touched, and taking the mark off later brings nothing back.
      statements.push(
        env.DB.prepare("UPDATE native_affiliate_commissions SET status = 'reversed' WHERE order_id = ?1 AND status = 'pending'").bind(orderId),
        env.DB.prepare("UPDATE native_affiliate_org_commissions SET status = 'reversed' WHERE order_id = ?1 AND status = 'pending'").bind(orderId),
      );
    }
    await env.DB.batch(statements);
    return response(await readAdminOrder(env, orderId));
  }
  const detail = url.pathname.match(/^\/api\/v1\/admin\/orders\/([^/]+)$/);
  if (detail) {
    const order = await readAdminOrder(env, detail[1]!);
    if (!order) {
      return Response.json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found' } }, { status: 404, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    return response(order);
  }

  // eSIM orders fulfill themselves through the BOSS hook on payment. When
  // that automation fails (or stalls unverified), the operator re-drives it
  // here instead of faking a shipment. processBossPaidOrder is intent-first
  // idempotent: completed/created lines are skipped, failed/pending re-drive,
  // unverified surfaces for review.
  const redeliverMatch = url.pathname.match(/^\/api\/v1\/admin\/orders\/([^/]+)\/esim\/redeliver$/);
  if (redeliverMatch && request.method === 'POST') {
    const orderId = decodeURIComponent(redeliverMatch[1]);
    const row = await env.DB.prepare('SELECT payload FROM native_order_snapshots WHERE id = ?1').bind(orderId).first<{ payload: string }>();
    if (!row) {
      return Response.json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found' } }, { status: 404, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    let order: Record<string, unknown>;
    try {
      order = JSON.parse(row.payload) as Record<string, unknown>;
    } catch {
      return Response.json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found' } }, { status: 404, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    const items = Array.isArray(order.items) ? order.items as Array<Record<string, unknown>> : [];
    if (!items.some((item) => typeof item.productId === 'string' && item.productId.startsWith('boss-'))) {
      return Response.json({ success: false, error: { code: 'NOT_ESIM_ORDER', message: 'Redeliver only applies to BOSS eSIM orders' } }, { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    if (String(order.paymentStatus) !== 'PAID') {
      return Response.json({ success: false, error: { code: 'ORDER_NOT_PAID', message: 'Only paid eSIM orders can be redelivered' } }, { status: 409, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    try {
      const result = await processBossPaidOrder(env, orderId, `admin-redeliver-${crypto.randomUUID()}`);
      const refreshed = await env.DB.prepare(
        'SELECT status, boss_order_no, error, payload_json, updated_at FROM native_boss_order_lines WHERE order_id = ?1 ORDER BY id',
      ).bind(orderId).first<BossFulfillmentRow>();
      return response({
        triggered: true,
        placed: result.placed,
        skipped: result.skipped,
        esimFulfillment: esimFulfillmentFromLine(refreshed ?? undefined),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const code = message.includes('UNVERIFIED') ? 'ESIM_UNVERIFIED' : 'REDELIVER_FAILED';
      const status = message.includes('UNVERIFIED') ? 409 : 502;
      return Response.json({ success: false, error: { code, message } }, { status, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
  }

  // Admin manual fulfilment: record a carrier + tracking shipment, advance
  // the order to SHIPPED, and notify the customer. Provider-based label
  // creation (kuaidi100/4PX) plugs into the same shipments table later.
  const shipMatch = url.pathname.match(/^\/api\/v1\/admin\/orders\/([^/]+)\/ship$/);
  if (shipMatch && request.method === 'POST') {
    const orderId = decodeURIComponent(shipMatch[1]);
    const body = await request.json<Record<string, unknown>>().catch(() => null);
    const trackingNumber = typeof body?.trackingNumber === 'string' ? body.trackingNumber.trim() : '';
    const carrier = typeof body?.carrier === 'string' ? body.carrier.trim() : '';
    if (!trackingNumber || !carrier) {
      return Response.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'carrier and trackingNumber are required' } }, { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    const row = await env.DB.prepare('SELECT payload, user_id FROM native_order_snapshots WHERE id = ?1').bind(orderId).first<{ payload: string; user_id: string }>();
    if (!row) {
      return Response.json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found' } }, { status: 404, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    const order = JSON.parse(row.payload) as Record<string, unknown>;
    if (String(order.status) === 'CANCELLED') {
      return Response.json({ success: false, error: { code: 'ORDER_CANCELLED', message: 'Cancelled orders cannot be shipped' } }, { status: 409, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    // Only physical goods take a carrier shipment. eSIM orders self-provision
    // through the BOSS hook (redeliver re-drives the automation); other
    // digital items deliver by content, not freight.
    const shipItems = Array.isArray(order.items) ? order.items as Array<Record<string, unknown>> : [];
    const hasPhysical = shipItems.some((item) => item.productKind === 'goods' || item.productKind === 'consumable');
    if (!hasPhysical) {
      const isEsim = shipItems.some((item) => typeof item.productId === 'string' && item.productId.startsWith('boss-'));
      return Response.json({
        success: false,
        error: isEsim
          ? { code: 'ESIM_AUTO_FULFILLED', message: 'eSIM orders are fulfilled automatically — use esim/redeliver if provisioning failed' }
          : { code: 'DIGITAL_NO_SHIPMENT', message: 'Digital orders deliver without a carrier shipment' },
      }, { status: 409, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    // Default the scope from the delivery country when the caller omits it.
    const shipTo = order.shippingAddress as Record<string, unknown> | null | undefined;
    const country = shipTo && typeof shipTo === 'object' ? String((shipTo as Record<string, unknown>).country ?? '') : '';
    const scope = body?.scope === 'international' || body?.scope === 'domestic'
      ? String(body?.scope)
      : country.toUpperCase() === 'CN' ? 'domestic' : 'international';
    const created = await upsertSupplierShipment(env.DB, {
      orderId,
      carrierName: carrier,
      carrierCode: typeof body?.carrierCode === 'string' && body.carrierCode.trim() ? body.carrierCode.trim() : scope,
      trackingNumber,
      trackingUrl: typeof body?.trackingUrl === 'string' && body.trackingUrl.trim() ? body.trackingUrl.trim() : null,
      status: 'SHIPPED',
    });
    if (!created) {
      return Response.json({ success: false, error: { code: 'SHIPMENT_FAILED', message: 'Shipment could not be recorded' } }, { status: 500, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    const now = new Date().toISOString();
    Object.assign(order, { status: 'SHIPPED', updatedAt: now });
    const trackingUrl = typeof body?.trackingUrl === 'string' && body.trackingUrl.trim() ? body.trackingUrl.trim() : null;
    await env.DB.batch([
      env.DB.prepare('UPDATE native_order_snapshots SET status = ?, payload = ?, source_updated_at = ? WHERE id = ?')
        .bind('SHIPPED', JSON.stringify(order), now, orderId),
      env.DB.prepare(
        `INSERT INTO native_bokmoo_notifications (id, user_id, type, title, body, metadata_json, created_at)
         VALUES (?1, ?2, 'order', ?3, ?4, ?5, ?6)`,
      ).bind(
        crypto.randomUUID(),
        row.user_id,
        'Order shipped',
        `Order ${orderId} has shipped via ${carrier}. Tracking: ${trackingNumber}${trackingUrl ? ` (${trackingUrl})` : ''}`,
        JSON.stringify({ orderId, trackingNumber, carrier, scope, provider: 'manual' }),
        now,
      ),
    ]);
    const refreshed = await attachCustomer(env.DB, await attachShipments(env.DB, order));
    applyShippingAddressDisplay(refreshed);
    applyItemsSummary(refreshed);
    return response(refreshed);
  }
  const page = integer(url.searchParams.get('page'), 1, 1_000_000);
  const limit = integer(url.searchParams.get('limit'), 10, 100);
  const status = url.searchParams.get('status');
  // The statuses of a group the list is read over — the ones a figure of the orders page counts.
  // Read here, once, so a bad one is refused before any order is looked up.
  const group = parseOrderStatuses(url.searchParams.get('statuses'), status);
  if (group.error) {
    return Response.json({ success: false, error: { code: 'VALIDATION_ERROR', message: group.error } }, { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
  }
  const search = url.searchParams.get('search')?.trim().toLowerCase();
  // The range the list is read over: the order's creation time, both ends included.
  const created = parseOrderCreatedRange(url.searchParams.get('createdFrom'), url.searchParams.get('createdTo'));
  if (created.error) {
    return Response.json({ success: false, error: { code: 'VALIDATION_ERROR', message: created.error } }, { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
  }
  // The kind of order the list is read over, when it is read over one at all.
  const kind = url.searchParams.get('kind');
  const kindFilter = kind === null ? undefined : parseOrderKind(kind);
  if (kind !== null && !kindFilter) {
    return Response.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'kind must be one of: normal, gift, test' } }, { status: 400, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
  }
  const clauses = ['1 = 1'];
  const bindings: Array<string | number> = [];
  if (status) { bindings.push(status); clauses.push(`status = ?${bindings.length}`); }
  if (group.statuses) {
    bindings.push(...group.statuses);
    const first = bindings.length - group.statuses.length + 1;
    clauses.push(`status IN (${group.statuses.map((_, index) => `?${first + index}`).join(', ')})`);
  }
  if (search) { bindings.push(`%${search}%`); clauses.push(`searchable_text LIKE ?${bindings.length}`); }
  if (kindFilter) {
    // The kind is on the payment record; an order without one is an ordinary order.
    bindings.push(kindFilter);
    clauses.push(`COALESCE((SELECT m.order_kind FROM native_order_metadata m WHERE m.order_id = native_order_snapshots.id), 'normal') = ?${bindings.length}`);
  }
  if (created.range) {
    // Compared as points in time, not as text: a snapshot may have written its creation time in any
    // ISO 8601 form. An order whose time cannot be read is in no range.
    bindings.push(created.range.createdFrom, created.range.createdTo);
    clauses.push(`julianday(json_extract(payload, '$.createdAt')) BETWEEN julianday(?${bindings.length - 1}) AND julianday(?${bindings.length})`);
  }
  const where = clauses.join(' AND ');
  const totalRow = await env.DB.prepare(`SELECT COUNT(*) AS total FROM native_order_snapshots WHERE ${where}`).bind(...bindings).first<{ total: number }>();
  const total = totalRow?.total ?? 0;
  const rows = await env.DB.prepare(
    `SELECT id, status, payload, source_updated_at, order_number, imported_at FROM native_order_snapshots
     WHERE ${where} ORDER BY json_extract(payload, '$.createdAt') DESC LIMIT ?${bindings.length + 1} OFFSET ?${bindings.length + 2}`,
  ).bind(...bindings, limit, (page - 1) * limit).all<AdminOrderRow>();
  const items = await Promise.all(rows.results.map((row) => attachShipments(env.DB, JSON.parse(row.payload) as AdminOrder)));
  await attachOrderNumbers(env, rows.results, items);
  items.forEach(applyItemsSummary);
  await attachCustomers(env.DB, items);
  for (const order of items) {
    applyShippingAddressDisplay(order);
    applyItemsSummary(order);
    applyFulfillmentKind(order);
  }
  await attachEsimFulfillmentBatch(env.DB, items);
  await attachOrderKinds(env.DB, items);
  return response({ items, page, limit, total, totalPages: total === 0 ? 0 : Math.ceil(total / limit) });
}
