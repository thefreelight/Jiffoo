import { ApiError, knownPrismaOperation } from '@/utils/api-errors';
/**
 * Admin Order Service
 * Handles order management operations including shipping, refunds, and cancellations
 */

import { prisma } from '@/config/database';
import { OrderStatus as PrismaOrderStatus, type Prisma } from '@prisma/client';
import { systemSettingsService } from '@/core/settings/service';
import { CacheService } from '@/core/cache/service';
import { getTodayAndYesterdayRangeUtc } from '@/utils/timezone';
import { OrderStatus, PaymentStatus, closedOrderStatuses } from '@/core/order/policy';
import { AuditService } from '@/core/audit/service';
import { OrderService } from '@/core/order/service';
import { InventoryService } from '@/core/inventory/service';
import { recordPaymentNotCharged, recordPaymentSucceeded } from '@/core/payment/reconciliation';
import { PaymentService } from '@/core/payment/service';
import { recordOfflineRefund } from '@/core/payment/refunds';
import { lockOrder, lockPayment } from '@/core/shared/locks';
import { callContract } from '@/core/extensions/runtime/plugin-runtime';
import { PLUGIN_CONTRACT_VERSIONS } from '@jiffoo/shared';
import { orderDimensionFilterValues, orderWhere, orderSort, type OrderDimension, type OrderFilter, type OrderSort } from './list-query';
import { assertOrderPaymentAccount } from '@/core/payment/order-account-policy';
import type { PaymentAccountIdentity } from '@jiffoo/shared';

function codedError(code: import('@/utils/api-errors').ErrorCode, _message: string): ApiError {
  return new ApiError(code);
}

function calculateTrendPercent(current: number, previous: number): number {
  if (previous === 0) {
    return current === 0 ? 0 : 100;
  }
  return Number((((current - previous) / previous) * 100).toFixed(2));
}

// Match unresolved attempts accepted by the existing manual payment-review operation.
export function paymentReviewWhere(): Prisma.PaymentWhereInput {
  return { status: 'REQUIRES_REVIEW', reviewResolution: null };
}

type OrderStatsResult = {
  statusCounts: Record<string, number>;
  dimensionCounts: Record<OrderDimension, Record<string, number>>;
  classificationCounts: Record<'NORMAL' | 'GIFT' | 'TEST' | 'UNCLASSIFIED', number>;
  paymentReviewCount: number;
  metrics: {
    totalOrders: number;
    paidOrders: number;
    shippedOrders: number;
    refundedOrders: number;
    totalRevenue: number;
    historicalUnclassifiedRevenue: number;
    currency: string;
    totalOrdersTrend: number;
    paidOrdersTrend: number;
    shippedOrdersTrend: number;
    refundedOrdersTrend: number;
    totalRevenueTrend: number;
  };
};

export class AdminOrderService {
  static async resolvePaymentReview(orderId: string, paymentId: string, actorId: string, outcome: 'PAID' | 'NOT_CHARGED', reference: string) {
    reference = reference?.trim();
    if (!reference) throw new ApiError('PAYMENT_REFERENCE_REQUIRED');
    await prisma.$transaction(async tx => {
      await lockOrder(tx, orderId);
      await lockPayment(tx, paymentId);
      const payment = await tx.payment.findUnique({ where: { id: paymentId } });
      if (!payment || payment.orderId !== orderId) throw new ApiError('NOT_FOUND');
      const paidResolution = await tx.adminAuditEvent.findFirst({ where: {
        targetType: 'payment', targetId: paymentId, action: 'PAYMENT_REVIEW_CONFIRMED_PAID',
      } });
      if (payment.reviewResolution || paidResolution || payment.status !== 'REQUIRES_REVIEW') {
        const summary = paidResolution?.summary as { reference?: string } | undefined;
        if ((outcome === 'NOT_CHARGED' && payment.reviewResolution === 'NOT_CHARGED' && payment.reviewReference === reference)
          || (outcome === 'PAID' && paidResolution && summary?.reference === reference)) return;
        throw new ApiError('PAYMENT_REVIEW_ALREADY_RESOLVED');
      }
      if (outcome === 'PAID') {
        const changed = await recordPaymentSucceeded({ paymentId, providerPaymentId: reference,
          providerEventId: `review:${paymentId}`, actorType: 'admin', actorId, manualReference: reference,
          reason: 'admin_review_confirmed_paid', reviewConfirmation: true,
        }, tx);
        if (!changed) throw new ApiError('PAYMENT_REVIEW_ALREADY_RESOLVED');
      } else {
        await recordPaymentNotCharged({ paymentId, actorId, reference }, tx);
      }
      await AuditService.write(tx, { actorId,
        action: outcome === 'PAID' ? 'PAYMENT_REVIEW_CONFIRMED_PAID' : 'PAYMENT_REVIEW_CLOSED_NOT_CHARGED',
        targetType: 'payment', targetId: paymentId, summary: { paymentId, orderId, reference, outcome },
      });
    });
    await CacheService.incrementOrderVersion({ scope: 'admin.order-management', reference: orderId });
    return this.getOrderById(orderId);
  }

  static async getOrderStats(filter: OrderFilter = {}): Promise<OrderStatsResult> {
    // The statistics aggregate the whole orders table, so the result is
    // cached. The key carries the order cache version, so a write that bumps
    // the version changes the key and the statistics are recomputed. The
    // store currency and timezone are part of the key because the reported
    // totals and the day boundaries follow them. The TTL is the backstop for
    // a write that does not bump the version.
    const [currency, timezone, cacheVersion] = await Promise.all([
      systemSettingsService.getShopCurrency(),
      systemSettingsService.getTimezone(),
      CacheService.getOrderVersion(),
    ]);
    const base = orderWhere(filter);
    const within = (where: Prisma.OrderWhereInput = {}): Prisma.OrderWhereInput => Object.keys(base).length ? { AND: [base, where] } : where;
    const count = (where?: Prisma.OrderWhereInput) => prisma.order.count({ where: within(where) });
    const cacheKey = `stats:admin-order-stats:v4:order-v${cacheVersion}:${currency}:${timezone}:${encodeURIComponent(JSON.stringify(base))}`;
    const cached = await CacheService.get<OrderStatsResult>(cacheKey);
    if (cached) return cached;

    const { statusGroups, paymentReviewCount, classificationGroups, dimensionCounts } = await prisma.$transaction(async tx => {
      const dimensions = Object.keys(orderDimensionFilterValues) as OrderDimension[];
      const counts = await Promise.all(dimensions.map(async dimension => [dimension, Object.fromEntries(await Promise.all(
        orderDimensionFilterValues[dimension].map(async status => [status, await tx.order.count({ where: within(orderWhere({ [dimension]: status })) })]),
      ))] as const));
      return {
        statusGroups: await tx.order.groupBy({ by: ['status'], where: base, _count: { _all: true } }),
        paymentReviewCount: await tx.order.count({ where: within({ payments: { some: paymentReviewWhere() } }) }),
        classificationGroups: await tx.order.groupBy({ by: ['classification'], where: base, _count: { _all: true } }),
        dimensionCounts: Object.fromEntries(counts) as OrderStatsResult['dimensionCounts'],
      };
    }, { isolationLevel: 'RepeatableRead' });
    const statusCounts = Object.fromEntries(Object.values(PrismaOrderStatus).map(status => [status, 0]));
    for (const group of statusGroups) statusCounts[group.status] = group._count._all;
    const classificationCounts = { NORMAL: 0, GIFT: 0, TEST: 0, UNCLASSIFIED: 0 };
    for (const group of classificationGroups) classificationCounts[group.classification ?? 'UNCLASSIFIED'] = group._count._all;
    const { startOfTodayUtc, startOfYesterdayUtc } = getTodayAndYesterdayRangeUtc(timezone);
    const salesWhere = { classification: 'NORMAL' as const, currency, paymentStatus: PaymentStatus.PAID };

    const [
      totalOrders, 
      paidRevenue, 
      paidOrders, 
      shippedOrders, 
      refundedOrders,
      todayTotalOrders, 
      yesterdayTotalOrders, 
      todayPaidOrders, 
      yesterdayPaidOrders, 
      todayShippedOrders, 
      yesterdayShippedOrders,
      todayRefundedOrders,
      yesterdayRefundedOrders,
      todayRevenue, 
      yesterdayRevenue,
      historicalUnclassifiedRevenue,
    ] = await Promise.all([
      count(),
      prisma.order.aggregate({
        _sum: { totalAmount: true },
        where: within({
          ...salesWhere,
          status: { notIn: closedOrderStatuses() },
        }),
      }),
      count(salesWhere),
      count({ status: OrderStatus.SHIPPED }),
      count({ status: OrderStatus.REFUNDED }),
      count({ createdAt: { gte: startOfTodayUtc } }),
      count({ createdAt: { gte: startOfYesterdayUtc, lt: startOfTodayUtc } }),
      count({ ...salesWhere, createdAt: { gte: startOfTodayUtc } }),
      count({ ...salesWhere, createdAt: { gte: startOfYesterdayUtc, lt: startOfTodayUtc } }),
      count({ status: OrderStatus.SHIPPED, createdAt: { gte: startOfTodayUtc } }),
      count({ status: OrderStatus.SHIPPED, createdAt: { gte: startOfYesterdayUtc, lt: startOfTodayUtc } }),
      count({ status: OrderStatus.REFUNDED, createdAt: { gte: startOfTodayUtc } }),
      count({ status: OrderStatus.REFUNDED, createdAt: { gte: startOfYesterdayUtc, lt: startOfTodayUtc } }),
      prisma.order.aggregate({
        _sum: { totalAmount: true },
        where: within({
          ...salesWhere,
          status: { notIn: closedOrderStatuses() },
          createdAt: { gte: startOfTodayUtc },
        }),
      }),
      prisma.order.aggregate({
        _sum: { totalAmount: true },
        where: within({
          ...salesWhere,
          status: { notIn: closedOrderStatuses() },
          createdAt: { gte: startOfYesterdayUtc, lt: startOfTodayUtc },
        }),
      }),
      prisma.order.aggregate({
        _sum: { totalAmount: true },
        where: within({ ...salesWhere, classification: null, status: { notIn: closedOrderStatuses() } }),
      }),
    ]);

    const result: OrderStatsResult = {
      statusCounts,
      dimensionCounts,
      classificationCounts,
      paymentReviewCount,
      metrics: {
        totalOrders,
        paidOrders,
        shippedOrders,
        refundedOrders,
        totalRevenue: Number(paidRevenue._sum.totalAmount || 0),
        historicalUnclassifiedRevenue: Number(historicalUnclassifiedRevenue._sum.totalAmount || 0),
        currency,
        totalOrdersTrend: calculateTrendPercent(todayTotalOrders, yesterdayTotalOrders),
        paidOrdersTrend: calculateTrendPercent(todayPaidOrders, yesterdayPaidOrders),
        shippedOrdersTrend: calculateTrendPercent(todayShippedOrders, yesterdayShippedOrders),
        refundedOrdersTrend: calculateTrendPercent(todayRefundedOrders, yesterdayRefundedOrders),
        totalRevenueTrend: calculateTrendPercent(
          Number(todayRevenue._sum.totalAmount || 0),
          Number(yesterdayRevenue._sum.totalAmount || 0)
        ),
      }
    };
    await CacheService.set(cacheKey, result, { ttl: 30 });
    return result;
  }

  /**
   * Get orders list - flattened response for UI display
   * Returns: { items: [...], pagination: {...} }
   */
  static async getOrders(page = 1, limit = 20, status?: string, search?: string, paymentStatus?: OrderFilter['paymentStatus'], paymentReview?: 'required', options: OrderSort & Omit<OrderFilter, 'status' | 'search' | 'paymentStatus' | 'paymentReview'> = {}) {
    const skip = (page - 1) * limit;
    const where = orderWhere({ status, search, paymentStatus, paymentReview, ...options });
    const searchText = search?.trim();


    // Try cache
    const filters = { contractVersion: 2, status, search: searchText || undefined, paymentStatus: paymentStatus ?? null, paymentReview: paymentReview ?? null, ...options,
      statuses: typeof where.status === 'object' ? where.status.in : undefined };
    // The cache version is captured once, before the query, and the entry is
    // stored under that same version. A write that commits while the query
    // runs bumps the version, so the stored entry lands under the old key,
    // which no reader asks for any more, instead of poisoning the new key
    // with the pre-write list.
    const cacheVersion = await CacheService.getOrderVersion();
    const cached = await CacheService.getOrderList(page, limit, filters, cacheVersion);
    if (cached) return cached;

    const [orders, total] = await Promise.all([
      prisma.order.findMany({
        where,
        skip,
        take: limit,
        orderBy: orderSort(options),
        select: {
          id: true,
          orderNumber: true,
          classification: true,
          customerEmail: true,
          status: true,
          paymentStatus: true,
          totalAmount: true,
          currency: true,
          createdAt: true,
          userId: true,
          user: {
            select: {
              id: true,
              email: true,
              username: true
            }
          },
          _count: {
            select: { items: true }
          },
          items: { select: { quantity: true } },
          payments: { where: paymentReviewWhere(), select: { id: true }, take: 1 },
        }
      }),
      prisma.order.count({ where })
    ]);

    const result = {
      items: orders.map(order => ({
        id: order.id,
        orderNumber: order.orderNumber,
        classification: order.classification,
        status: order.status,
        paymentStatus: order.paymentStatus,
        totalAmount: Number(order.totalAmount),
        // Every order keeps the currency it was placed in, so a store that
        // serves more than one currency reports the amount of each order in
        // the currency of that order.
        currency: order.currency,
        createdAt: order.createdAt.toISOString(),
        itemsCount: order._count.items,
        itemQuantitySum: order.items.reduce((sum, item) => sum + item.quantity, 0),
        requiresPaymentReview: order.payments.length > 0,
        customer: {
          id: order.user?.id || null,
          email: order.user?.email || order.customerEmail || null,
          username: order.user?.username || null
        }
      })),
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit)
    };

    // Save to cache (30s TTL for admin orders)
    await CacheService.setOrderList(page, limit, result, filters, 30, cacheVersion);

    return result;
  }

  static async getOrderNeighbors(orderId: string, filter: OrderFilter & OrderSort = {}) {
    const where = orderWhere(filter);
    const anchor = await prisma.order.findUnique({ where: { id: orderId }, select: { id: true, createdAt: true, totalAmount: true } });
    if (!anchor) throw new ApiError('NOT_FOUND');
    const field = filter.sortBy ?? 'createdAt', direction = filter.sortOrder ?? 'desc';
    const side = (before: boolean): Prisma.OrderWhereInput => {
      const comparison = before === (direction === 'asc') ? 'lt' : 'gt';
      return { OR: [{ [field]: { [comparison]: anchor[field] } }, { [field]: anchor[field], id: { [comparison]: anchor.id } }] };
    };
    // Range comparisons and LIMIT 1 keep neighbour lookup in the database.
    const [total, matched, preceding, previous, next] = await prisma.$transaction([
      prisma.order.count({ where }),
      prisma.order.count({ where: { AND: [where, { id: orderId }] } }),
      prisma.order.count({ where: { AND: [where, side(true)] } }),
      prisma.order.findFirst({ where: { AND: [where, side(true)] }, orderBy: orderSort({ sortBy: field, sortOrder: direction === 'asc' ? 'desc' : 'asc' }), select: { id: true } }),
      prisma.order.findFirst({ where: { AND: [where, side(false)] }, orderBy: orderSort({ sortBy: field, sortOrder: direction }), select: { id: true } }),
    ], { isolationLevel: 'RepeatableRead' });
    return { position: matched ? preceding + 1 : null, total, previousId: previous?.id ?? null, nextId: next?.id ?? null };
  }

  /**
   * Get order by ID - projected detail response for editing/viewing
   */
  static async getOrderById(orderId: string) {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        paymentStatus: true,
        totalAmount: true,
        subtotalAmount: true,
        classification: true,
        checkoutQuoteId: true,
        checkoutTerms: true,
        shippingAmount: true,
        taxAmount: true,
        taxInclusive: true,
        customerEmail: true,
        statusHistory: {
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { createdAt: true, fromStatus: true, toStatus: true, fromPaymentStatus: true, toPaymentStatus: true, actorType: true },
        },
        expiresAt: true,
        lastPaymentAttemptAt: true,
        paymentAttempts: true,
        lastPaymentMethod: true,
        paymentMethod: true,
        cancelReason: true,
        cancelledAt: true,
        createdAt: true,
        updatedAt: true,
        user: {
          select: {
            id: true,
            email: true,
            username: true,
            locale: true
          }
        },
        shippingAddress: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            phone: true,
            addressLine1: true,
            addressLine2: true,
            city: true,
            state: true,
            postalCode: true,
            country: true
          }
        },
        items: {
          select: {
            id: true,
            quantity: true,
            unitPrice: true,
            lineTotal: true,
            catalogSnapshot: true,
            productId: true,
            variantId: true,
            fulfillmentStatus: true,
          }
        },
        shipments: {
          select: {
            id: true,
            carrier: true,
            trackingNumber: true,
            status: true,
            shippedAt: true,
            deliveredAt: true,
            fulfillmentId: true,
            fulfillmentStatus: true
          }
        }
      }
    });

    if (!order) {
      return null;
    }

    // The detail reads are independent of each other, so they run concurrently
    // instead of one after the other.
    const [
      customerOrderCount,
      customerOrderNumber,
      payments,
      refundCaptures,
      currency,
    ] = await Promise.all([
      order.user ? prisma.order.count({ where: { userId: order.user.id } }) : Promise.resolve(1),
      order.user ? prisma.order.count({ where: { userId: order.user.id, OR: [
        { createdAt: { lt: order.createdAt } }, { createdAt: order.createdAt, id: { lte: order.id } },
      ] } }) : Promise.resolve(1),
      // The payments of the order are read once. The latest attempt is the
      // first row of the descending result and the review list is the same
      // result in ascending order.
      prisma.payment.findMany({ where: { orderId }, orderBy: { attemptNumber: 'desc' } }),
      prisma.paymentLedger.findMany({
        where: { orderId, eventType: 'SUCCEEDED' },
        include: { refunds: { where: { status: { in: ['COMPLETED', 'PENDING'] } },
          select: { reference: true, status: true, amount: true }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] } },
        orderBy: { createdAt: 'asc' },
      }),
      systemSettingsService.getShopCurrency(),
    ]);
    const latestPayment = payments.length > 0 ? payments[0] : null;
    const paymentReviews = [...payments].reverse();
    const shippingAddr = order.shippingAddress ? {
      recipientName: `${order.shippingAddress.firstName} ${order.shippingAddress.lastName}`.trim(),
      phone: order.shippingAddress.phone,
      street: order.shippingAddress.addressLine1,
      street2: order.shippingAddress.addressLine2,
      city: order.shippingAddress.city,
      state: order.shippingAddress.state,
      zipCode: order.shippingAddress.postalCode,
      country: order.shippingAddress.country
    } : null;

    // The plugin contract call stays outside any transaction.
    const canRecordManualPayment = !['UNKNOWN', 'REQUIRES_REVIEW'].includes(latestPayment?.status || '') && (order.status === OrderStatus.PENDING || order.status === OrderStatus.CANCELLED) && order.paymentStatus !== PaymentStatus.PAID && order.paymentMethod
      ? await callContract(order.paymentMethod, 'payment', PLUGIN_CONTRACT_VERSIONS.payment, 'describe', {
        storeCurrency: currency,
      }).then((description: { requiresManualConfirmation: boolean; account: PaymentAccountIdentity }) => {
        if (order.checkoutQuoteId || order.classification === 'TEST') assertOrderPaymentAccount(order, description.account);
        return description.requiresManualConfirmation;
      }).catch(() => false)
      : false;

    const refundResolutions = refundCaptures.filter(row => row.refundRequired).map(row => ({
      paymentId: row.paymentId, providerPaymentId: row.providerPaymentId!, amount: Number(row.amount), currency: row.currency,
      status: row.refunds.filter(refund => refund.status === 'COMPLETED')
        .reduce((balance, refund) => balance.minus(refund.amount), row.amount).lte(0) ? 'resolved' as const : 'pending' as const,
      reference: row.refunds.find(refund => refund.status === 'COMPLETED')?.reference ?? null,
    }));
    const refundRequired = refundResolutions.some(row => row.status === 'pending');
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      customerOrderNumber,
      customerOrderCount,
      classification: order.classification,
      contactEmail: order.customerEmail,
      status: order.status,
      paymentStatus: order.paymentStatus,
      refundRequired,
      refundResolutions,
      canRefundOrder: refundCaptures.some(row => !row.refundRequired
        && row.refunds.reduce((balance, refund) => balance.minus(refund.amount), row.amount).gt(0)),
      paymentAttemptState: latestPayment?.status ?? null,
      paymentReviews: paymentReviews.map(payment => ({
        paymentId: payment.id, attemptNumber: payment.attemptNumber, status: payment.status, amount: Number(payment.amount), currency: payment.currency,
        failureReason: payment.failureReason, reviewResolution: payment.reviewResolution,
        reviewResolvedAt: payment.reviewResolvedAt?.toISOString() ?? null,
        reviewResolvedBy: payment.reviewResolvedBy, reviewReference: payment.reviewReference,
      })),
      totalAmount: Number(order.totalAmount),
      amounts: { subtotal: Number(order.subtotalAmount), shipping: Number(order.shippingAmount), tax: Number(order.taxAmount), taxInclusive: order.taxInclusive, total: Number(order.totalAmount) },
      timeline: order.statusHistory.map(row => ({ at: row.createdAt.toISOString(), fromStatus: row.fromStatus, toStatus: row.toStatus,
        fromPaymentStatus: row.fromPaymentStatus, toPaymentStatus: row.toPaymentStatus, actorType: row.actorType })),
      currency,
      notes: null,
      paymentMethod: order.paymentMethod,
      canRecordManualPayment,
      paymentAttempts: order.paymentAttempts,
      lastPaymentAttemptAt: order.lastPaymentAttemptAt ? order.lastPaymentAttemptAt.toISOString() : null,
      expiresAt: order.expiresAt ? order.expiresAt.toISOString() : null,
      cancelReason: order.cancelReason,
      cancelledAt: order.cancelledAt ? order.cancelledAt.toISOString() : null,
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
      customer: {
        id: order.user?.id || null,
        email: order.user?.email || order.customerEmail || null,
        username: order.user?.username || null
      },
      shippingAddress: shippingAddr,
      items: order.items.map(item => {
        const snapshot = OrderService.catalogSnapshotView(item.catalogSnapshot, order.user?.locale);
        return {
          id: item.id,
          quantity: item.quantity,
          unitPrice: Number(item.unitPrice),
          totalPrice: Number(item.lineTotal),
          productId: item.productId,
          productName: snapshot.productName,
          productImages: snapshot.productImages,
          variantId: item.variantId,
          skuCode: snapshot.skuCode,
          variantName: snapshot.variantName,
          fulfillmentStatus: item.fulfillmentStatus
        };
      }),
      shipments: order.shipments.map(s => ({
        id: s.id,
        carrier: s.carrier || '',
        trackingNumber: s.trackingNumber || '',
        status: s.status,
        shippedAt: s.shippedAt ? s.shippedAt.toISOString() : null,
        deliveredAt: s.deliveredAt ? s.deliveredAt.toISOString() : null,
        fulfillmentId: s.fulfillmentId ?? null,
        fulfillmentStatus: s.fulfillmentStatus ?? null
      }))
    };
  }

  static async recordManualPayment(orderId: string, actorId: string, reference: string) {
    reference = reference?.trim();
    if (!reference) throw new ApiError('PAYMENT_REFERENCE_REQUIRED');
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, paymentStatus: true, paymentMethod: true, classification: true, checkoutTerms: true, checkoutQuoteId: true },
    });
    if (!order) {
      throw new ApiError('NOT_FOUND');
    }
    const recorded = await prisma.paymentLedger.findFirst({ where: { orderId, eventType: 'SUCCEEDED', actorType: 'admin', manualReference: reference } });
    if (recorded) return this.getOrderById(orderId);

    if (!order.paymentMethod) {
      throw codedError('MANUAL_CONFIRMATION_NOT_SUPPORTED', 'Manual confirmation is not supported for this order.');
    }
    const installation = await prisma.pluginInstallation.findUnique({
      where: { pluginSlug_instanceKey: { pluginSlug: order.paymentMethod, instanceKey: 'default' } },
      include: { plugin: { select: { deletedAt: true } } },
    });
    if (installation && (!installation.enabled || installation.deletedAt || installation.plugin.deletedAt)) {
      throw codedError('PAYMENT_PROVIDER_DISABLED', 'Payment provider is disabled; manual confirmation is unavailable.');
    }
    const description = await callContract(order.paymentMethod, 'payment', PLUGIN_CONTRACT_VERSIONS.payment, 'describe', {
      storeCurrency: await systemSettingsService.getShopCurrency(),
    }) as { requiresManualConfirmation: boolean; account: PaymentAccountIdentity };
    if (order.checkoutQuoteId || order.classification === 'TEST') assertOrderPaymentAccount(order, description.account);
    if (!description.requiresManualConfirmation) {
      throw codedError('MANUAL_CONFIRMATION_NOT_SUPPORTED', 'Manual confirmation is not supported for this order.');
    }

    const payment = await prisma.payment.findFirst({
      where: {
        orderId,
        paymentMethod: order.paymentMethod,
        status: { in: ['PENDING','CANCELLED','FAILED','EXPIRED'] },
        sessionId: { not: null },
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!payment) {
      if (await prisma.payment.findFirst({ where: { orderId, status: 'CREATING' } })) throw new ApiError('PAYMENT_ATTEMPT_OPEN');
      throw new ApiError('VALIDATION_ERROR');
    }

    const paymentRecorded = await knownPrismaOperation(() => recordPaymentSucceeded({
      paymentId: payment.id,
      providerEventId: `manual:${payment.id}`,
      providerPaymentId: `manual:${reference}`,
      reason: 'manual_payment_recorded',
      actorType: 'admin',
      actorId,
      manualReference: reference,
    }), { notFound: 'NOT_FOUND' });
    if (!paymentRecorded) {
      // The capture was already bound to another payment, so the manual
      // payment was not recorded and the attempt needs review. The
      // administrator must see that conflict instead of a success that did
      // not happen.
      await CacheService.incrementOrderVersion({ scope: 'admin.order-management', reference: orderId });
      throw new ApiError('PAYMENT_REVIEW_ALREADY_RESOLVED');
    }

    await CacheService.incrementOrderVersion({ scope: 'admin.order-management', reference: orderId });
    return this.getOrderById(orderId);
  }

  /**
   * Ship order - create shipment record with tracking info
   *
   * The fulfilment of the order is asked from the order module before the
   * transaction opens, so the provider never holds a transaction open and a
   * failing provider never blocks the shipment.
   */
  static async shipOrder(orderId: string, data: {
    carrier: string;
    trackingNumber: string;
    items?: Array<{ orderItemId: string; quantity: number }>;
  }) {
    const source = await prisma.order.findUnique({ where: { id: orderId }, select: { advancedOrderVersion: true } });
    if (source?.advancedOrderVersion === 1) throw new ApiError('INVALID_ORDER_TRANSITION');
    const fulfillment = await OrderService.requestFulfilment(orderId);
    await prisma.$transaction(async (tx) => {
      await OrderService.shipOrder(tx, {
        orderId,
        carrier: data.carrier,
        trackingNumber: data.trackingNumber,
        items: data.items,
        fulfillment,
      });
    });

    // Invalidate list cache
    await CacheService.incrementOrderVersion({ scope: 'admin.order-management', reference: orderId });

    return this.getOrderById(orderId);
  }

  static async deliverOrder(orderId: string) {
    await prisma.$transaction(async (tx) => {
      const source = await tx.order.findUnique({ where: { id: orderId }, select: { advancedOrderVersion: true } });
      if (source?.advancedOrderVersion === 1) throw new ApiError('INVALID_ORDER_TRANSITION');
      await OrderService.deliverOrder(tx, { orderId });
    });
    await CacheService.incrementOrderVersion({ scope: 'admin.order-management', reference: orderId });
    return this.getOrderById(orderId);
  }

  /** Existing admin command: register the remaining offline refund on the accepted capture. */
  static async refundOrder(orderId: string, data: { reason?: string; idempotencyKey: string; reference: string; actorId: string }) {
    const capture = await prisma.paymentLedger.findFirst({
      where: { orderId, eventType: 'SUCCEEDED', refundRequired: false }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    if (!capture) {
      const order = await OrderService.getOrderProjection(prisma, orderId);
      if (!order) throw new ApiError('NOT_FOUND');
      if (order.paymentStatus !== PaymentStatus.PAID) throw new ApiError('INVALID_ORDER_TRANSITION');
      throw new ApiError('VALIDATION_ERROR');
    }
    await recordOfflineRefund({ ...data, orderId, captureId: capture.id });
    await CacheService.incrementOrderVersion({ scope: 'admin.order-management', reference: orderId });
    return this.getOrderById(orderId);
  }

  static async resolveRefundRequiredPayment(orderId: string, data: {
    paymentId: string; providerPaymentId: string; reference: string; idempotencyKey: string; actorId: string;
  }) {
    const capture = await prisma.paymentLedger.findFirst({
      where: { orderId, paymentId: data.paymentId, providerPaymentId: data.providerPaymentId, eventType: 'SUCCEEDED', refundRequired: true },
    });
    if (!capture) {
      if (!await OrderService.getOrderProjection(prisma, orderId)) throw new ApiError('NOT_FOUND');
      throw new ApiError('VALIDATION_ERROR');
    }
    await recordOfflineRefund({ ...data, orderId, captureId: capture.id, requireUnapplied: true, reason: capture.refundReason ?? undefined });
    await CacheService.incrementOrderVersion({ scope: 'admin.order-management', reference: orderId });
    return this.getOrderById(orderId);
  }

  static async cancelOrder(orderId: string, data: {
    cancelReason: string;
  }) {
    const stockChanges: Awaited<ReturnType<typeof InventoryService.incrementStock>>[] = [];
    await prisma.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const order = await OrderService.getOrderProjection(tx, orderId);
      if (!order) throw new ApiError('NOT_FOUND');
      await PaymentService.cancelPendingForOrder(tx, orderId);
      await OrderService.cancelOrderByAdmin(tx, { orderId, cancelReason: data.cancelReason });

      const deductions = order.checkoutQuoteId ? await InventoryService.readOrderDeductions(tx, order.id) : order.items;
      for (const item of deductions) {
        stockChanges.push(await knownPrismaOperation(() => InventoryService.incrementStock(tx, item.variantId, item.quantity, {
          type: 'return',
          reason: 'order_cancelled',
          referenceId: order.id,
          metadata: { orderNumber: order.orderNumber },
        }), { notFound: 'NOT_FOUND' }));
      }
    });

    if (stockChanges.length) await CacheService.invalidateCatalogStock(stockChanges);
    // Invalidate list cache
    await CacheService.incrementOrderVersion({ scope: 'admin.order-management', reference: orderId });

    return this.getOrderById(orderId);
  }
}
