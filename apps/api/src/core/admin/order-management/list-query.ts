import type { FulfillmentUnitStatus, OrderStatus, Prisma, PromotionRedemptionStatus, RefundStatus, ShipmentStatus } from '@prisma/client';
import { ApiError } from '@/utils/api-errors';
import { orderStatusValues, PaymentStatus } from '@/core/order/policy';

export const orderDimensionFilterValues = {
  paymentStatus: ['PAID', 'UNPAID', 'REFUNDED', 'NOT_REQUIRED'],
  unitStatus: ['WAITING_FUNDS', 'READY', 'IN_PROGRESS', 'UNKNOWN', 'DELIVERED', 'FAILED', 'CANCELLED'],
  shipmentStatus: ['PENDING', 'SHIPPED', 'DELIVERED', 'FAILED', 'CANCELLED'],
  refundStatus: ['PENDING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  promotionStatus: ['RESERVED', 'CONSUMED', 'RELEASED'],
} as const;
export type OrderDimension = keyof typeof orderDimensionFilterValues;

export interface OrderFilter {
  customerId?: string;
  classification?: 'NORMAL' | 'GIFT' | 'TEST' | 'UNCLASSIFIED';
  status?: string;
  statuses?: string;
  search?: string;
  paymentStatus?: 'PAID' | 'UNPAID' | 'REFUNDED' | 'NOT_REQUIRED';
  paymentReview?: 'required';
  unitStatus?: FulfillmentUnitStatus;
  shipmentStatus?: ShipmentStatus;
  refundStatus?: RefundStatus;
  promotionStatus?: PromotionRedemptionStatus;
  createdFrom?: string;
  createdTo?: string;
}
export interface OrderSort {
  sortBy?: 'createdAt' | 'totalAmount';
  sortOrder?: 'asc' | 'desc';
}
export type OrderExportSelection = { mode: 'ids'; ids: string[] }
  | { mode: 'filter'; filter: OrderFilter; excludeIds?: string[] };

function orderStatusWhere({ status, statuses }: OrderFilter): Prisma.OrderWhereInput['status'] {
  if (statuses === undefined) return status ? status as OrderStatus : undefined;

  const allowed = orderStatusValues();
  const names = statuses.split(',').map(name => name.trim().toUpperCase() as OrderStatus);
  if (status !== undefined || names.length > allowed.length || names.some(name => !allowed.includes(name))) {
    throw new ApiError('VALIDATION_ERROR');
  }
  return { in: [...new Set(names)].sort() };
}

export function orderWhere(filter: OrderFilter): Prisma.OrderWhereInput {
  if (filter.createdFrom && filter.createdTo && new Date(filter.createdFrom) > new Date(filter.createdTo)) {
    throw new ApiError('INVALID_TIME_RANGE');
  }
  const search = filter.search?.trim();
  const status = orderStatusWhere(filter);
  if (filter.classification !== undefined && !['NORMAL', 'GIFT', 'TEST', 'UNCLASSIFIED'].includes(filter.classification)) {
    throw new ApiError('VALIDATION_ERROR');
  }
  return {
    ...(filter.customerId ? { userId: filter.customerId } : {}),
    ...(filter.classification ? { classification: filter.classification === 'UNCLASSIFIED' ? null : filter.classification } : {}),
    ...(status ? { status } : {}),
    ...(filter.paymentStatus ? { paymentStatus: filter.paymentStatus === 'UNPAID' ? { in: [PaymentStatus.PENDING, PaymentStatus.FAILED] } : filter.paymentStatus } : {}),
    ...(filter.paymentReview ? { payments: { some: { status: 'REQUIRES_REVIEW', reviewResolution: null } } } : {}),
    ...(filter.unitStatus ? { items: { some: { fulfillmentUnits: { some: { status: filter.unitStatus } } } } } : {}),
    ...(filter.shipmentStatus ? { shipments: { some: { status: filter.shipmentStatus } } } : {}),
    ...(filter.refundStatus ? { refunds: { some: { status: filter.refundStatus, capture: { refundRequired: false } } } } : {}),
    ...(filter.promotionStatus ? { promotionRedemptions: { some: { status: filter.promotionStatus } } } : {}),
    ...(filter.createdFrom || filter.createdTo ? { createdAt: {
      ...(filter.createdFrom ? { gte: new Date(filter.createdFrom) } : {}),
      ...(filter.createdTo ? { lt: new Date(filter.createdTo) } : {}),
    } } : {}),
    ...(search ? { OR: [
      { id: { contains: search, mode: 'insensitive' } },
      { orderNumber: { contains: search, mode: 'insensitive' } },
      { customerEmail: { contains: search, mode: 'insensitive' } },
      { user: { email: { contains: search, mode: 'insensitive' } } },
      { user: { username: { contains: search, mode: 'insensitive' } } },
    ] } : {}),
  };
}

export function orderSort({ sortBy = 'createdAt', sortOrder = 'desc' }: OrderSort): Prisma.OrderOrderByWithRelationInput[] {
  return [{ [sortBy]: sortOrder }, { id: sortOrder }];
}
