import { type NativeAuthEnv } from './auth';
import { ADMIN_PERMISSIONS } from './native-rbac';
import { requireAdminPermission } from './admin-access';
import { attachShipments, upsertSupplierShipment } from './shipments';
import { processBossPaidOrder } from './boss-orders';
import { attachOrderNumbers, type OrderNumberEnv } from './order-numbers';
import { enqueueEsimIssuedEmail, enqueueShipmentEmail } from './mail-outbox';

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

/** What the issued mail names: the order's BOSS eSIM lines, by name, variant and quantity. */
function esimItemsOf(order: AdminOrder): Array<{ name: string; variant: string | null; quantity: number }> {
  const items = Array.isArray(order.items) ? order.items as Array<Record<string, unknown>> : [];
  return items
    .filter((item) => typeof item.productId === 'string' && item.productId.startsWith('boss-'))
    .map((item) => ({
      name: typeof item.productName === 'string' && item.productName ? item.productName : 'eSIM',
      variant: typeof item.variantName === 'string' && item.variantName ? item.variantName : null,
      quantity: Number(item.quantity) || 1,
    }));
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
  if (request.method !== 'GET' && !isShipPost && !isRedeliverPost && !isFulfillPost) return null;
  if (!/^\/api\/v1\/admin\/orders(?:\/[^/]+(?:\/(?:ship|esim\/redeliver|fulfill))?)?$/.test(url.pathname)) return null;
  const fulfillMatch = isFulfillPost ? url.pathname.match(/^\/api\/v1\/admin\/orders\/([^/]+)\/fulfill$/) : null;
  const gate = await requireAdminPermission(request, env, fulfillMatch ? ADMIN_PERMISSIONS.ORDERS_WRITE : ADMIN_PERMISSIONS.ORDERS_READ);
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
      // The customer hears it from us by mail — only when this call actually
      // placed the order upstream; a re-drive that found nothing to place stays silent.
      if (result.placed > 0) {
        await enqueueEsimIssuedEmail(env, { orderId, items: esimItemsOf(order) });
      }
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
  const detail = url.pathname.match(/^\/api\/v1\/admin\/orders\/([^/]+)$/);
  if (detail) {
    const row = await env.DB.prepare('SELECT id, payload, order_number, imported_at FROM native_order_snapshots WHERE id = ?1')
      .bind(detail[1]).first<AdminOrderRow>();
    if (!row) {
      return Response.json({ success: false, error: { code: 'NOT_FOUND', message: 'Order not found' } }, { status: 404, headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-orders' } });
    }
    const order = await attachCustomer(env.DB, await attachShipments(env.DB, JSON.parse(row.payload) as AdminOrder));
    await attachOrderNumbers(env, [row], [order]);
    applyShippingAddressDisplay(order);
    applyItemsSummary(order);
    applyFulfillmentKind(order);
    await attachEsimFulfillment(env.DB, order);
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
  const search = url.searchParams.get('search')?.trim().toLowerCase();
  const clauses = ['1 = 1'];
  const bindings: Array<string | number> = [];
  if (status) { bindings.push(status); clauses.push(`status = ?${bindings.length}`); }
  if (search) { bindings.push(`%${search}%`); clauses.push(`searchable_text LIKE ?${bindings.length}`); }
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
  return response({ items, page, limit, total, totalPages: total === 0 ? 0 : Math.ceil(total / limit) });
}
