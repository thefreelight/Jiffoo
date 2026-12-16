type DeliveryEnv = Pick<Cloudflare.Env, 'DB'>;

interface OrderSnapshotRow {
  payload: string;
}

interface OrderItemRecord extends Record<string, unknown> {
  id?: unknown;
  productId?: unknown;
  variantId?: unknown;
  quantity?: unknown;
  fulfillmentStatus?: unknown;
  fulfillmentData?: unknown;
}

interface PoolCandidateRow {
  id: string;
  code: string;
}

export interface AutoDeliveryResult {
  issued: number;
  pending: number;
  orderDelivered: boolean;
}

function isMissingPoolSchema(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('no such column') || message.includes('no such table');
}

function isRedemptionOrder(order: Record<string, unknown>): boolean {
  const discounts = Array.isArray(order.appliedDiscounts) ? order.appliedDiscounts : [];
  return discounts.some((entry) => typeof entry === 'object' && entry !== null && (entry as { kind?: unknown }).kind === 'redemption');
}

function isRedemptionItem(item: OrderItemRecord): boolean {
  const data = item.fulfillmentData && typeof item.fulfillmentData === 'object'
    ? item.fulfillmentData as Record<string, unknown>
    : null;
  if (!data) return false;
  return data.sourcePlugin === 'coupon' || typeof data.redemptionCode === 'string';
}

/**
 * Allocates pre-minted `delivery_pool = 1` redemption codes for every eligible
 * line item on a paid order, writes them onto the order snapshot (so both the
 * storefront order page and the subsequent paid-order receipt email surface
 * them), and advances the order to `DELIVERED` once all items are delivered.
 *
 * Guarantees:
 * - Redemption orders themselves never trigger auto-delivery (no infinite loop).
 * - Products without any `delivery_pool = 1` codes are untouched.
 * - Retries of `payment.succeeded` are idempotent per `(order_id, order_item_id)`.
 * - Concurrent deliveries cannot issue the same code twice (guarded UPDATE).
 */
export async function deliverPaidOrderRedemptionCodes(
  env: DeliveryEnv,
  orderId: string,
  now: string,
): Promise<AutoDeliveryResult> {
  const snapshot = await env.DB.prepare(
    'SELECT payload FROM native_order_snapshots WHERE id = ?1',
  ).bind(orderId).first<OrderSnapshotRow>();
  if (!snapshot?.payload) return { issued: 0, pending: 0, orderDelivered: false };

  let order: Record<string, unknown>;
  try {
    order = JSON.parse(snapshot.payload) as Record<string, unknown>;
  } catch {
    return { issued: 0, pending: 0, orderDelivered: false };
  }

  // Loop guard: a zero-total order created by redeeming a code must never auto-issue another code.
  if (isRedemptionOrder(order)) return { issued: 0, pending: 0, orderDelivered: false };

  const items = Array.isArray(order.items) ? order.items as OrderItemRecord[] : [];
  if (items.length === 0) return { issued: 0, pending: 0, orderDelivered: false };

  let totalIssued = 0;
  let totalPending = 0;
  let changed = false;
  const updatedItems: Array<{ id: string; payload: string }> = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    if (isRedemptionItem(item)) continue;

    const productId = typeof item.productId === 'string' ? item.productId.trim() : '';
    const variantId = typeof item.variantId === 'string' && item.variantId.trim() ? item.variantId.trim() : null;
    const itemId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `line-${index}`;
    const quantity = Number.isInteger(Number(item.quantity)) ? Math.max(0, Number(item.quantity)) : 0;
    if (!productId || quantity < 1) continue;

    let alreadyIssued: PoolCandidateRow[];
    try {
      const existing = await env.DB.prepare(
        `SELECT id, code FROM native_product_redemption_codes
         WHERE issued_order_id = ?1 AND issued_order_item_id = ?2
         ORDER BY issued_at ASC, id ASC`,
      ).bind(orderId, itemId).all<PoolCandidateRow>();
      alreadyIssued = existing.results ?? [];
    } catch (error) {
      if (isMissingPoolSchema(error)) return { issued: 0, pending: 0, orderDelivered: false };
      throw error;
    }

    const allocated = alreadyIssued.map((row) => row.code);
    const needed = quantity - allocated.length;

    if (needed > 0) {
      // Only products that actually have a configured delivery pool participate;
      // ordinary goods/services/eSIMs stay untouched in awaiting_shipment.
      if (allocated.length === 0) {
        const poolCheck = await env.DB.prepare(
          `SELECT 1 AS present FROM native_product_redemption_codes
           WHERE delivery_pool = 1 AND product_id = ?1 AND (variant_id = ?2 OR variant_id IS NULL)
           LIMIT 1`,
        ).bind(productId, variantId).first<{ present: number }>();
        if (!poolCheck) continue;
      }

      const maxAttempts = needed + 8;
      let attempts = 0;
      while (allocated.length < quantity && attempts < maxAttempts) {
        attempts += 1;
        const candidate = await env.DB.prepare(
          `SELECT codes.id, codes.code
           FROM native_product_redemption_codes codes
           LEFT JOIN native_product_redemption_claims claims ON claims.code_id = codes.id
           WHERE codes.delivery_pool = 1
             AND codes.active = 1
             AND codes.issued_order_id IS NULL
             AND claims.code_id IS NULL
             AND codes.product_id = ?1
             AND (codes.variant_id = ?2 OR codes.variant_id IS NULL)
             AND (codes.expires_at IS NULL OR codes.expires_at > CURRENT_TIMESTAMP)
           ORDER BY CASE WHEN codes.variant_id = ?2 THEN 0 ELSE 1 END, codes.created_at ASC, codes.id ASC
           LIMIT 1`,
        ).bind(productId, variantId).first<PoolCandidateRow>();
        if (!candidate) break;

        const claim = await env.DB.prepare(
          `UPDATE native_product_redemption_codes
           SET issued_order_id = ?1, issued_order_item_id = ?2, issued_at = ?3
           WHERE id = ?4 AND delivery_pool = 1 AND active = 1 AND issued_order_id IS NULL`,
        ).bind(orderId, itemId, now, candidate.id).run();
        if ((claim.meta?.changes ?? 0) === 1) {
          allocated.push(candidate.code);
          totalIssued += 1;
        }
      }
    }

    const existingData = item.fulfillmentData && typeof item.fulfillmentData === 'object'
      ? { ...(item.fulfillmentData as Record<string, unknown>) }
      : {};
    const shortage = Math.max(0, quantity - allocated.length);
    totalPending += shortage;

    if (allocated.length > 0) {
      existingData.code = allocated.join('\n');
      existingData.codes = allocated;
      existingData.deliveryMode = 'auto';
    }
    if (shortage > 0) {
      existingData.pendingCodeCount = shortage;
      item.fulfillmentStatus = 'awaiting_shipment';
    } else {
      delete existingData.pendingCodeCount;
      item.fulfillmentStatus = 'delivered';
    }
    item.fulfillmentData = existingData;
    changed = true;

    if (typeof item.id === 'string' && item.id.trim()) {
      updatedItems.push({ id: item.id.trim(), payload: JSON.stringify(item) });
    }
  }

  if (!changed) return { issued: totalIssued, pending: totalPending, orderDelivered: false };

  const orderStatus = String(order.status ?? '').toUpperCase();
  const allItemsDelivered = items.every((item) => String(item.fulfillmentStatus ?? '').toLowerCase() === 'delivered');
  let orderDelivered = false;
  if (allItemsDelivered && (orderStatus === 'PAID' || orderStatus === 'PROCESSING')) {
    order.status = 'DELIVERED';
    orderDelivered = true;
  }
  order.updatedAt = now;
  order.items = items;

  const statements: D1PreparedStatement[] = [
    env.DB.prepare(
      'UPDATE native_order_snapshots SET status = ?1, payload = ?2, source_updated_at = ?3 WHERE id = ?4',
    ).bind(String(order.status ?? 'PROCESSING'), JSON.stringify(order), now, orderId),
    ...updatedItems.map((entry) => env.DB.prepare(
      'UPDATE native_order_items SET payload = ?1 WHERE id = ?2 AND order_id = ?3',
    ).bind(entry.payload, entry.id, orderId)),
  ];
  await env.DB.batch(statements);

  return { issued: totalIssued, pending: totalPending, orderDelivered };
}

/**
 * Deactivates any unredeemed auto-delivered codes belonging to a fully refunded
 * order so refunded buyers cannot redeem them afterwards. Revoked codes stay
 * `active = 0` and are never returned to the pool (since the buyer already saw
 * the code string).
 */
export async function revokeRefundedOrderRedemptionCodes(env: DeliveryEnv, orderId: string): Promise<number> {
  try {
    const result = await env.DB.prepare(
      `UPDATE native_product_redemption_codes
       SET active = 0
       WHERE issued_order_id = ?1
         AND active = 1
         AND id NOT IN (SELECT code_id FROM native_product_redemption_claims)`,
    ).bind(orderId).run();
    return Number(result.meta?.changes ?? 0);
  } catch (error) {
    if (isMissingPoolSchema(error)) return 0;
    throw error;
  }
}
