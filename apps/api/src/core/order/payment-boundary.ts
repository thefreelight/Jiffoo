import type { OrderPaymentStatus as PrismaOrderPaymentStatus, OrderStatus as PrismaOrderStatus } from '@prisma/client';
import type { prisma } from '@/config/database';
import { ApiError } from '@/utils/api-errors';
import { paidOrderItems } from '@/core/shared/paid-order';
import { OrderStatus, PaymentStatus, assertOrderTransition } from './policy';
import { recordOrderStatusHistory, type OrderStatusHistoryWriter } from './status-history';
import { rereadOrder, writeOrderState, type OrderStateClient } from './state-write';
import type { OrderPaidPayload, OrderStatusType, PaymentStatusType } from './types';
export { publishOrderFunding } from './unit-finance';

type Transaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type PaymentOrderClient = Pick<Transaction, 'order'>;

/** Resolve the currency for the owned order before binding a payment provider account. */
export function readPaymentOrderCurrency(tx: PaymentOrderClient, orderId: string, userId: string | null) {
  return tx.order.findFirst({ where: { id: orderId, userId }, select: { currency: true, classification: true, checkoutTerms: true, checkoutQuoteId: true, advancedOrderVersion: true, paymentMethod: true } });
}

export async function readOwnedPaymentOrder(tx: PaymentOrderClient, orderId: string, userId: string | null) {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { id: true, userId: true, status: true, paymentStatus: true, paymentMethod: true, paymentAttempts: true, totalAmount: true, currency: true,
      classification: true, checkoutTerms: true, checkoutQuoteId: true, advancedOrderVersion: true, unpaidExpiresAt: true },
  });
  if (!order || order.userId !== userId) throw new ApiError('NOT_FOUND');
  return order;
}

export function paymentOrderRejection(order: Awaited<ReturnType<typeof readOwnedPaymentOrder>>, now?: Date) {
  if (order.paymentStatus === PaymentStatus.PAID || order.paymentStatus === PaymentStatus.REFUNDED) return 'ORDER_ALREADY_PAID';
  if (order.status !== OrderStatus.PENDING || (now && order.advancedOrderVersion === 1 && order.unpaidExpiresAt && order.unpaidExpiresAt <= now)) return 'ORDER_NOT_PAYABLE';
  return null;
}

/** Use after locking the order in the caller's payment reservation transaction. */
export async function readPayableOrder(tx: PaymentOrderClient, orderId: string, userId: string | null) {
  const order = await readOwnedPaymentOrder(tx, orderId, userId);
  const reason = paymentOrderRejection(order);
  if (reason) throw new ApiError(reason);
  return order;
}

/** The order supplies the customer identity for failed payment events. */
export function readPaymentOrderCustomer(tx: PaymentOrderClient, orderId: string) {
  return tx.order.findUnique({ where: { id: orderId }, select: { userId: true } });
}

/** Project the immutable purchase terms after the caller locks the order. */
export function readPaymentOrderAccountPolicy(tx: PaymentOrderClient, orderId: string) {
  return tx.order.findUnique({ where: { id: orderId }, select: {
    classification: true, checkoutTerms: true, checkoutQuoteId: true, advancedOrderVersion: true, paymentMethod: true,
  } });
}

/**
 * Apply a successful capture to the order.
 *
 * The order module owns the order state machine: it evaluates the outcome
 * against the (locked) order row, applies the transition, writes the status
 * history and returns the decision so the payment module can record the
 * matching payment ledger entry.
 *
 * The write carries the state that was read as its own predicate, so a
 * transition that lost the race never overwrites a newer state. A write
 * that lost the race re-reads the order and recomputes the decision, so the
 * returned decision stays truthful and the refund decision is never lost.
 */
export async function applyPaymentSucceeded(tx: OrderStateClient & OrderStatusHistoryWriter, input: {
  orderId: string;
  reason?: string;
  actorType: string;
  actorId?: string;
  metadata?: Record<string, unknown>;
  receivedAt?: Date;
}): Promise<{
  status: OrderStatusType;
  paymentStatus: PaymentStatusType;
  changed: boolean;
  refundRequired: boolean;
  refundReason: string | null;
}> {
  const maxAttempts = 3;
  let order = await tx.order.findUnique({ where: { id: input.orderId } });
  if (!order) throw new ApiError('NOT_FOUND');
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const expired = order.advancedOrderVersion === 1 && !!order.unpaidExpiresAt &&
      order.unpaidExpiresAt <= (input.receivedAt ?? new Date());
    const firstPaid = order.status === OrderStatus.PENDING && !expired
      && order.paymentStatus !== PaymentStatus.PAID
      && order.paymentStatus !== PaymentStatus.REFUNDED;
    if (firstPaid) assertOrderTransition(order.status, OrderStatus.PROCESSING, order.paymentStatus);
    const refundRequired = !firstPaid;
    const accepted = order.status !== OrderStatus.CANCELLED
      && (order.paymentStatus === PaymentStatus.PAID || order.paymentStatus === PaymentStatus.REFUNDED);
    const refundReason = refundRequired
      ? order.status === OrderStatus.CANCELLED && !(expired && order.cancelReason === 'unpaid timeout') ? 'cancelled_order_payment'
        : expired && !accepted ? 'late_order_payment' : 'additional_successful_payment'
      : null;

    let status = order.status as OrderStatusType;
    let paymentStatus = order.paymentStatus as PaymentStatusType;
    let changed = false;
    if (firstPaid) {
      const written = await writeOrderState(tx, order, {
        status: OrderStatus.PROCESSING,
        paymentStatus: PaymentStatus.PAID,
      });
      if (written === 0) {
        order = await rereadOrder(tx, input.orderId);
        continue;
      }
      status = OrderStatus.PROCESSING as OrderStatusType;
      paymentStatus = PaymentStatus.PAID as PaymentStatusType;
      changed = true;
    } else if (order.status === OrderStatus.CANCELLED && order.paymentStatus !== PaymentStatus.REFUNDED) {
      const written = await writeOrderState(tx, order, { paymentStatus: PaymentStatus.PAID });
      if (written === 0) {
        order = await rereadOrder(tx, input.orderId);
        continue;
      }
      status = order.status as OrderStatusType;
      paymentStatus = PaymentStatus.PAID as PaymentStatusType;
      changed = true;
    }

    await recordOrderStatusHistory(tx, {
      orderId: order.id,
      fromStatus: order.status as PrismaOrderStatus,
      toStatus: status as PrismaOrderStatus,
      fromPaymentStatus: order.paymentStatus as PrismaOrderPaymentStatus,
      toPaymentStatus: paymentStatus as PrismaOrderPaymentStatus,
      reason: refundRequired
        ? refundReason === 'late_order_payment' ? 'refund_required_after_late_payment'
          : refundReason === 'cancelled_order_payment' ? 'refund_required_after_cancelled_order_payment' : 'refund_required_after_additional_payment'
        : input.reason || 'payment_succeeded',
      actorType: input.actorType,
      actorId: input.actorId,
      metadata: { ...input.metadata, refundRequired },
    });

    return { status, paymentStatus, changed, refundRequired, refundReason };
  }
  // The state of the order kept changing under the writer: the capture is
  // not applied to the order, so the payment needs a refund. The decision
  // says so instead of reporting a transition that did not happen.
  const fresh = await rereadOrder(tx, input.orderId);
  return {
    status: fresh.status as OrderStatusType,
    paymentStatus: fresh.paymentStatus as PaymentStatusType,
    changed: false,
    refundRequired: true,
    refundReason: fresh.status === OrderStatus.CANCELLED ? 'cancelled_order_payment' : 'additional_successful_payment',
  };
}

/**
 * Apply a failed capture to the order. The order status itself is unchanged,
 * only the payment status moves to FAILED when the order is not paid or
 * refunded yet.
 *
 * The write carries the state that was read as its own predicate, so a
 * failure that lost the race never downgrades an order that was paid in the
 * meantime. A write that lost the race re-reads the order and recomputes
 * the decision, so the returned decision stays truthful.
 */
export async function applyPaymentFailed(tx: OrderStateClient & OrderStatusHistoryWriter, input: {
  orderId: string;
  actorType: string;
  actorId?: string;
}): Promise<{ status: OrderStatusType; paymentStatus: PaymentStatusType; changed: boolean }> {
  const maxAttempts = 3;
  let order = await tx.order.findUnique({ where: { id: input.orderId } });
  if (!order) throw new ApiError('NOT_FOUND');
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (order.paymentStatus === PaymentStatus.PAID || order.paymentStatus === PaymentStatus.REFUNDED) {
      return {
        status: order.status as OrderStatusType,
        paymentStatus: order.paymentStatus as PaymentStatusType,
        changed: false,
      };
    }
    const written = await writeOrderState(tx, order, { paymentStatus: PaymentStatus.FAILED });
    if (written === 0) {
      order = await rereadOrder(tx, input.orderId);
      continue;
    }
    await recordOrderStatusHistory(tx, {
      orderId: order.id,
      fromStatus: order.status as PrismaOrderStatus,
      toStatus: order.status as PrismaOrderStatus,
      fromPaymentStatus: order.paymentStatus as PrismaOrderPaymentStatus,
      toPaymentStatus: PaymentStatus.FAILED as PrismaOrderPaymentStatus,
      reason: 'payment_failed',
      actorType: input.actorType,
      actorId: input.actorId,
    });
    return {
      status: order.status as OrderStatusType,
      paymentStatus: PaymentStatus.FAILED as PaymentStatusType,
      changed: true,
    };
  }
  // The state of the order kept changing under the writer: the failure is
  // not applied to the order and the decision reports the state that the
  // order carries.
  const fresh = await rereadOrder(tx, input.orderId);
  return {
    status: fresh.status as OrderStatusType,
    paymentStatus: fresh.paymentStatus as PaymentStatusType,
    changed: false,
  };
}

/** Record a payment attempt on the order. */
export async function recordPaymentAttempt(tx: PaymentOrderClient, input: {
  orderId: string;
  attemptNumber: number;
  at: Date;
  method: string;
}): Promise<void> {
  await tx.order.update({
    where: { id: input.orderId },
    data: {
      paymentAttempts: input.attemptNumber,
      lastPaymentAttemptAt: input.at,
      lastPaymentMethod: input.method,
    },
  });
}

/**
 * The order body of the order.paid event payload. The order module owns the
 * catalog snapshot, so it also owns the payload that carries it.
 */
export async function getOrderPaidPayload(tx: PaymentOrderClient, orderId: string): Promise<OrderPaidPayload | null> {
  const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
  if (!order) return null;
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    userId: order.userId,
    customerEmail: order.customerEmail ?? null,
    totalAmount: Number(order.totalAmount),
    currency: order.currency,
    items: paidOrderItems(order.items),
    attribution: order.attribution as OrderPaidPayload['attribution'] ?? null,
    subtotalAmount: order.subtotalAmount.minus(order.discountAmount ?? 0).toFixed(2),
    shippingAmount: order.shippingAmount.toFixed(2),
    taxAmount: order.taxAmount.toFixed(2),
  };
}

/** Read only the line amounts needed to validate a proposed refund allocation. */
export function readRefundAllocationItems(tx: Pick<Transaction, 'orderItem'>, orderId: string) {
  return tx.orderItem.findMany({ where: { orderId }, select: {
    id: true, quantity: true, lineTotal: true, discountAmount: true, taxAmount: true,
  } });
}

/**
 * Order side of a refund: the order becomes refunded and the status history
 * records the refund.
 *
 * The write carries the state that was read as its own predicate, so a
 * refund that lost the race never overwrites a newer state. A write that
 * lost the race re-reads the order and recomputes the decision.
 */
export async function applyOrderRefund(tx: OrderStateClient & OrderStatusHistoryWriter, input: {
  orderId: string;
  reason?: string;
  actorId: string;
  metadata?: Record<string, unknown>;
}): Promise<{ status: OrderStatusType; paymentStatus: PaymentStatusType }> {
  const maxAttempts = 3;
  let order = await tx.order.findUnique({ where: { id: input.orderId } });
  if (!order) throw new ApiError('NOT_FOUND');
  if (order.paymentStatus !== PaymentStatus.PAID) throw new ApiError('INVALID_ORDER_TRANSITION');
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    assertOrderTransition(order.status, OrderStatus.REFUNDED, order.paymentStatus);
    const written = await writeOrderState(tx, order, {
      paymentStatus: PaymentStatus.REFUNDED,
      status: OrderStatus.REFUNDED,
    });
    if (written === 0) {
      const fresh = await rereadOrder(tx, input.orderId);
      // The payment of the order is not paid anymore, so the refund of
      // this order does not apply and the caller learns that the order
      // does not carry a refundable payment.
      if (fresh.paymentStatus !== PaymentStatus.PAID) throw new ApiError('INVALID_ORDER_TRANSITION');
      order = fresh;
      continue;
    }
    await recordOrderStatusHistory(tx, {
      orderId: order.id,
      fromStatus: order.status as PrismaOrderStatus,
      toStatus: OrderStatus.REFUNDED as PrismaOrderStatus,
      fromPaymentStatus: order.paymentStatus as PrismaOrderPaymentStatus,
      toPaymentStatus: PaymentStatus.REFUNDED as PrismaOrderPaymentStatus,
      reason: input.reason ?? 'admin_refund',
      actorType: 'admin',
      actorId: input.actorId,
      metadata: input.metadata,
    });
    return {
      status: OrderStatus.REFUNDED as OrderStatusType,
      paymentStatus: PaymentStatus.REFUNDED as PaymentStatusType,
    };
  }
  // The state of the order kept changing under the writer: the refund is
  // not applied to the order.
  await rereadOrder(tx, input.orderId);
  throw new ApiError('INVALID_ORDER_TRANSITION');
}
