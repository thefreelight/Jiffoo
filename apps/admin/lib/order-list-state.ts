import type { PaginationParams } from '@/lib/api';
import { listChoice, listDateRange, readListState, validListDate, type ListFields, type ListState } from '@/lib/hooks/use-list-state';
import { orderClassifications } from './order-classification';

export const orderStatuses = ['PENDING', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED'];
export const orderDimensions = {
  unitStatus: ['WAITING_FUNDS', 'READY', 'IN_PROGRESS', 'UNKNOWN', 'DELIVERED', 'FAILED', 'CANCELLED'],
  shipmentStatus: ['PENDING', 'SHIPPED', 'DELIVERED', 'FAILED', 'CANCELLED'],
  refundStatus: ['PENDING', 'COMPLETED', 'FAILED', 'CANCELLED'],
  promotionStatus: ['RESERVED', 'CONSUMED', 'RELEASED'],
} as const;
export type OrderDimensionFilters = { [K in keyof typeof orderDimensions]?: typeof orderDimensions[K][number] };
export const orderDimensionKeys = Object.keys(orderDimensions) as (keyof typeof orderDimensions)[];
export const emptyOrderDimensions = Object.fromEntries(orderDimensionKeys.map(key => [key, '']));

function dimensionValue<K extends keyof typeof orderDimensions>(key: K, value: string): typeof orderDimensions[K][number] | undefined {
  const options: readonly typeof orderDimensions[K][number][] = orderDimensions[key];
  return options.find(option => option === value);
}
export function orderStatusSelection(value: string): string[] {
  const entries = value.split(',').map(status => status.trim().toUpperCase());
  if (entries.length > orderStatuses.length || entries.some(status => !orderStatuses.includes(status))) return [];
  return orderStatuses.filter(status => entries.includes(status));
}

export const orderListFields: ListFields = {
  status: listChoice(['All', ...orderStatuses]),
  statuses: { default: '', valid: value => orderStatusSelection(value).length > 0 },
  classification: listChoice(['', ...orderClassifications]),
  ...Object.fromEntries(orderDimensionKeys.map(key => [key, listChoice(['', ...orderDimensions[key]])])),
  payment: listChoice(['all', 'paid', 'unpaid', 'review', 'refunded', 'not_required']),
  search: { default: '', valid: () => true }, date: listChoice(['all', 'today', 'last7', 'last30', 'custom']),
  customerId: { default: '', valid: () => true }, customerEmail: { default: '', valid: () => true },
  start: { default: '', valid: validListDate }, end: { default: '', valid: validListDate },
  sortBy: listChoice(['createdAt', 'totalAmount']), sortOrder: listChoice(['desc', 'asc']),
  page: { default: '1', valid: value => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) },
  pageSize: listChoice(['20', '50', '100']),
};
export type OrderListFilter = Pick<PaginationParams, 'status' | 'statuses' | 'classification' | 'search' | 'paymentStatus' | 'paymentReview' | 'createdFrom' | 'createdTo' | 'customerId'> & OrderDimensionFilters;
export type OrderListQuery = OrderListFilter & {
  sortBy: 'createdAt' | 'totalAmount'; sortOrder: 'asc' | 'desc';
};
export function orderListFilter(state: ListState): OrderListFilter {
  const statuses = orderStatusSelection(state.statuses).join(',');
  const classification = orderClassifications.find(value => value === state.classification);
  return {
    status: statuses || state.status === 'All' ? undefined : state.status,
    ...(statuses ? { statuses } : {}),
    ...(classification ? { classification } : {}),
    search: state.search.trim() || undefined,
    customerId: state.customerId || undefined,
    paymentStatus: ['paid', 'unpaid', 'refunded', 'not_required'].includes(state.payment) ? state.payment.toUpperCase() as OrderListQuery['paymentStatus'] : undefined,
    paymentReview: state.payment === 'review' ? 'required' : undefined,
    ...Object.fromEntries(orderDimensionKeys.flatMap(key => {
      const value = dimensionValue(key, state[key]);
      return value ? [[key, value]] : [];
    })),
  };
}
export function orderListQuery(url: string, timezone: string, now?: Date): OrderListQuery {
  const state = readListState(url.split('?')[1] ?? '', orderListFields);
  return {
    ...orderListFilter(state),
    search: state.search || undefined,
    ...listDateRange(state.date, state.start, state.end, timezone, now),
    sortBy: state.sortBy as OrderListQuery['sortBy'], sortOrder: state.sortOrder as OrderListQuery['sortOrder'],
  };
}
