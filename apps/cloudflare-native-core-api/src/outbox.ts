import { deliverNativeWebhooks } from './webhooks';
import { notifyNativePluginModules } from './native-plugin-modules/runtime';
import { submitNativeOdooOrders } from './external-orders';
import { createNativeAffiliateCommission } from './affiliate';
import { enqueueAffiliateCommissionEmail, enqueueOrganizationCommissionEmail, enqueueOrderPaidEmail, enqueueRefundEmail } from './mail-outbox';
import { processRemoteRadarPaidOrder } from './remoteradar-entitlements';
import { processBossPaidOrder } from './boss-orders';
import { deliverPaidOrderRedemptionCodes, revokeRefundedOrderRedemptionCodes } from './redemption-delivery';

interface OutboxRow {
  id: string;
  event_type: string;
  aggregate_id: string;
  payload: string;
  attempt_count: number;
}

interface OrderSnapshotRow {
  payload: string;
}

interface ReservationRow {
  product_id: string;
  variant_id: string;
  quantity: number;
}

export interface OutboxRunResult {
  scanned: number;
  delivered: number;
  failed: number;
}

type OutboxEnv = Pick<Cloudflare.Env, 'DB' | 'CORE_ORIGIN' | 'JWT_SECRET'>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// A paid order that is not a RemoteRadar product (or whose stored price no
// longer matches the published RemoteRadar price) is a legitimate non-target
// order, not a delivery failure; every other grant error must be retried.
const REMOTERADAR_GRANT_SKIPPED_ERRORS = new Set([
  'REMOTERADAR_ORDER_NOT_ELIGIBLE',
  'REMOTERADAR_ORDER_PRICE_MISMATCH',
]);

// Same contract for the BOSS eSIM fulfiller: instances without the BOSS
// secret and orders without BOSS-managed lines are legitimate non-targets.
// A line whose upstream create outcome is unknown is parked for operator
// review instead of risking a duplicate paid eSIM order.
const BOSS_FULFILL_SKIPPED_ERRORS = new Set([
  'BOSS_NOT_CONFIGURED',
  'BOSS_ORDER_NOT_ELIGIBLE',
  'BOSS_ORDER_UNVERIFIED',
]);

async function grantBossPaidOrder(env: OutboxEnv, event: OutboxRow): Promise<void> {
  let payload: { orderId?: unknown; providerEventId?: unknown } = {};
  try {
    payload = JSON.parse(event.payload) as { orderId?: unknown; providerEventId?: unknown };
  } catch {
    payload = {};
  }
  const orderId = typeof payload.orderId === 'string' && payload.orderId ? payload.orderId : event.aggregate_id;
  const providerEventId = typeof payload.providerEventId === 'string' && payload.providerEventId
    ? payload.providerEventId
    : event.id;
  try {
    const result = await processBossPaidOrder(env, orderId, providerEventId);
    if (result.placed > 0) {
      console.log(JSON.stringify({
        message: 'BOSS paid order placed',
        orderId,
        providerEventId,
        placed: result.placed,
      }));
    }
  } catch (error) {
    const message = errorMessage(error);
    if (!BOSS_FULFILL_SKIPPED_ERRORS.has(message)) throw error;
    console.log(JSON.stringify({
      message: 'BOSS paid-order fulfillment skipped',
      orderId,
      providerEventId,
      reason: message,
    }));
  }
}

async function grantRemoteRadarPaidOrderEntitlement(env: OutboxEnv, event: OutboxRow): Promise<void> {
  let payload: { orderId?: unknown; providerEventId?: unknown } = {};
  try {
    payload = JSON.parse(event.payload) as { orderId?: unknown; providerEventId?: unknown };
  } catch {
    payload = {};
  }
  const orderId = typeof payload.orderId === 'string' && payload.orderId ? payload.orderId : event.aggregate_id;
  const providerEventId = typeof payload.providerEventId === 'string' && payload.providerEventId
    ? payload.providerEventId
    : event.id;
  try {
    await processRemoteRadarPaidOrder(env, orderId, providerEventId);
  } catch (error) {
    const message = errorMessage(error);
    if (!REMOTERADAR_GRANT_SKIPPED_ERRORS.has(message)) throw error;
    console.log(JSON.stringify({
      message: 'remoteRadar paid-order grant skipped',
      orderId,
      providerEventId,
      reason: message,
    }));
  }
}

async function markDelivered(env: OutboxEnv, eventId: string, now: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE native_checkout_outbox
     SET delivered_at = ?1, last_attempted_at = ?1, attempt_count = attempt_count + 1, last_error = NULL
     WHERE id = ?2 AND delivered_at IS NULL`,
  ).bind(now, eventId).run();
}

async function fulfillPaidOrder(env: OutboxEnv, event: OutboxRow, now: string): Promise<void> {
  const snapshot = await env.DB.prepare(
    'SELECT payload FROM native_order_snapshots WHERE id = ?1',
  ).bind(event.aggregate_id).first<OrderSnapshotRow>();
  if (!snapshot) throw new Error(`Order snapshot ${event.aggregate_id} is missing`);

  const order = JSON.parse(snapshot.payload) as Record<string, unknown>;
  const items = Array.isArray(order.items) ? order.items as Array<Record<string, unknown>> : [];
  for (const item of items) {
    item.fulfillmentStatus = 'awaiting_shipment';
  }
  Object.assign(order, { status: 'PROCESSING', paymentStatus: 'PAID', updatedAt: now, items });

  const reservations = await env.DB.prepare(
    `SELECT product_id, variant_id, quantity
     FROM native_inventory_reservations
     WHERE order_id = ?1 AND active = 1`,
  ).bind(event.aggregate_id).all<ReservationRow>();

  const statements: D1PreparedStatement[] = [];
  for (const reservation of reservations.results) {
    statements.push(env.DB.prepare(
      `UPDATE native_inventory
       SET source_stock = MAX(0, source_stock - ?1), refreshed_at = ?2
       WHERE product_id = ?3 AND variant_id = ?4`,
    ).bind(reservation.quantity, now, reservation.product_id, reservation.variant_id));
  }
  statements.push(
    env.DB.prepare(
      `UPDATE native_inventory_reservations SET active = 0
       WHERE order_id = ?1 AND active = 1`,
    ).bind(event.aggregate_id),
    env.DB.prepare(
      `UPDATE native_order_snapshots
       SET status = 'PROCESSING', payload = ?1, source_updated_at = ?2
       WHERE id = ?3`,
    ).bind(JSON.stringify(order), now, event.aggregate_id),
  );
  await env.DB.batch(statements);
}

async function processEvent(env: OutboxEnv, event: OutboxRow): Promise<void> {
  const now = new Date().toISOString();
  if (event.event_type === 'payment.succeeded') {
    await fulfillPaidOrder(env, event, now);
    // The referrer's commission depends on the payment alone: it is recorded before the order goes on to the
    // store's other systems, so a system that is down, busy or refusing never holds back what a referrer is owed.
    // (A retry of this event finds the commission there and adds nothing.)
    const paidSnapshot = await env.DB.prepare('SELECT payload FROM native_order_snapshots WHERE id = ?1').bind(event.aggregate_id).first<OrderSnapshotRow>();
    if (paidSnapshot) {
      const commission = await createNativeAffiliateCommission(env, JSON.parse(paidSnapshot.payload) as Record<string, unknown>);
      if (commission) {
        await enqueueAffiliateCommissionEmail(env, commission.partner);
        if (commission.organization) await enqueueOrganizationCommissionEmail(env, commission.organization);
      }
    }
    await grantRemoteRadarPaidOrderEntitlement(env, event);
    await grantBossPaidOrder(env, event);
    await deliverPaidOrderRedemptionCodes(env, event.aggregate_id, now);
    // a hand-over to Odoo that does not go through is written down and retried by the timer; it never fails this event
    await submitNativeOdooOrders(env, event.aggregate_id);
    // the shopper's receipt goes out last, once the systems that provision what they bought have had their turn
    const receiptSnapshot = await env.DB.prepare('SELECT payload FROM native_order_snapshots WHERE id = ?1').bind(event.aggregate_id).first<OrderSnapshotRow>();
    if (receiptSnapshot) await enqueueOrderPaidEmail(env, JSON.parse(receiptSnapshot.payload) as Record<string, unknown>);
  }
  if (event.event_type === 'order.refunded') {
    const refund = JSON.parse(event.payload) as { amount?: unknown; fullyRefunded?: unknown; currency?: unknown; reason?: unknown };
    const amount = Number(refund.amount);
    if (Number.isFinite(amount) && amount > 0) {
      const metadata = await env.DB.prepare('SELECT currency FROM native_order_metadata WHERE order_id = ?1')
        .bind(event.aggregate_id).first<{ currency: string }>();
      await enqueueRefundEmail(env, {
        orderId: event.aggregate_id,
        amount,
        currency: typeof refund.currency === 'string' ? refund.currency : metadata?.currency ?? 'USD',
        fullyRefunded: refund.fullyRefunded === true,
        reason: typeof refund.reason === 'string' ? refund.reason : null,
      });
    }
    // A buyer who is refunded in full takes the commissions of that order with them. The store pays out what is left;
    // a commission that was already paid out is not touched here.
    if (refund.fullyRefunded === true) {
      await env.DB.batch([
        env.DB.prepare("UPDATE native_affiliate_commissions SET status = 'reversed' WHERE order_id = ?1 AND status = 'pending'").bind(event.aggregate_id),
        env.DB.prepare("UPDATE native_affiliate_org_commissions SET status = 'reversed' WHERE order_id = ?1 AND status = 'pending'").bind(event.aggregate_id),
      ]);
      await revokeRefundedOrderRedemptionCodes(env, event.aggregate_id);
    }
  }
  const snapshot = await env.DB.prepare('SELECT payload FROM native_order_snapshots WHERE id = ?1').bind(event.aggregate_id).first<OrderSnapshotRow>();
  const parsedPayload = JSON.parse(event.payload) as Record<string, unknown>;
  const eventPayload = event.event_type === 'order.refunded'
    ? { ...parsedPayload, ...(snapshot ? { order: JSON.parse(snapshot.payload) } : {}) }
    : snapshot ? { order: JSON.parse(snapshot.payload) } : parsedPayload;
  await deliverNativeWebhooks(env, event.id, event.event_type, eventPayload, event.attempt_count + 1);
  // Modules compiled into the worker are told about the event too; one that fails is logged and
  // the event is still delivered.
  for (const outcome of await notifyNativePluginModules(env, { id: event.id, type: event.event_type, payload: eventPayload })) {
    if (outcome.status === 'rejected') {
      console.error(JSON.stringify({ message: 'native plugin module failed on a store event', module: outcome.id, eventType: event.event_type, error: outcome.error }));
    }
  }
  await markDelivered(env, event.id, now);
}

async function claimEvent(env: OutboxEnv, eventId: string, now: string, staleBefore: string): Promise<boolean> {
  const claim = await env.DB.prepare(
    `UPDATE native_checkout_outbox
     SET last_attempted_at = ?1
     WHERE id = ?2 AND delivered_at IS NULL
       AND (last_attempted_at IS NULL OR last_attempted_at < ?3)`,
  ).bind(now, eventId, staleBefore).run();
  return (claim.meta.changes ?? 0) === 1;
}

export async function processCheckoutOutbox(env: OutboxEnv, limit = 25): Promise<OutboxRunResult> {
  const pending = await env.DB.prepare(
    `SELECT id, event_type, aggregate_id, payload, attempt_count
     FROM native_checkout_outbox
     WHERE delivered_at IS NULL AND attempt_count < 10
       AND (last_attempted_at IS NULL OR last_attempted_at < ?2)
     ORDER BY created_at ASC
     LIMIT ?1`,
  ).bind(limit, new Date(Date.now() - 5 * 60_000).toISOString()).all<OutboxRow>();
  const result: OutboxRunResult = { scanned: pending.results.length, delivered: 0, failed: 0 };

  for (const event of pending.results) {
    const claimedAt = new Date().toISOString();
    const staleBefore = new Date(Date.now() - 5 * 60_000).toISOString();
    if (!await claimEvent(env, event.id, claimedAt, staleBefore)) continue;
    try {
      await processEvent(env, event);
      result.delivered += 1;
    } catch (error: unknown) {
      result.failed += 1;
      const message = errorMessage(error).slice(0, 1000);
      await env.DB.prepare(
        `UPDATE native_checkout_outbox
         SET attempt_count = attempt_count + 1, last_attempted_at = ?1, last_error = ?2
         WHERE id = ?3 AND delivered_at IS NULL`,
      ).bind(new Date().toISOString(), message, event.id).run();
      console.error(JSON.stringify({
        message: 'native checkout outbox delivery failed',
        eventId: event.id,
        eventType: event.event_type,
        aggregateId: event.aggregate_id,
        error: message,
      }));
    }
  }
  return result;
}

/**
 * Triggers immediate fulfillment after a payment is confirmed so digital codes
 * and order notifications do not wait for the next scheduled cron tick.
 * Any transient failure is logged and left for the scheduled cron to retry.
 */
export async function flushCheckoutOutboxBestEffort(
  env: Pick<Cloudflare.Env, 'DB'> & Partial<Omit<OutboxEnv, 'DB'>>,
  limit = 5,
): Promise<void> {
  try {
    await processCheckoutOutbox(env as OutboxEnv, limit);
  } catch (error: unknown) {
    console.error(JSON.stringify({
      message: 'immediate checkout outbox flush failed; scheduled cron will retry',
      error: errorMessage(error),
    }));
  }
}
