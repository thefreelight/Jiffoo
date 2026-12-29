import type { PaginationParams } from '@/lib/api';
import { listChoice, listDateRange, readListState, validListDate, type ListFields, type ListState } from '@/lib/hooks/use-list-state';
import { orderClassifications } from './order-classification';

export const orderStatuses = ['PENDING', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED'];
export function orderStatusSelection(value: string): string[] {
  const entries = value.split(',').map(status => status.trim().toUpperCase());
  if (entries.length > orderStatuses.length || entries.some(status => !orderStatuses.includes(status))) return [];
  return orderStatuses.filter(status => entries.includes(status));
}

export const orderListFields: ListFields = {
  status: listChoice(['All', ...orderStatuses]),
  statuses: { default: '', valid: value => orderStatusSelection(value).length > 0 },
  classification: listChoice(['', ...orderClassifications]),
  payment: listChoice(['all', 'paid', 'unpaid', 'review', 'refunded']),
  search: { default: '', valid: () => true }, date: listChoice(['all', 'today', 'last7', 'last30', 'custom']),
  customerId: { default: '', valid: () => true }, customerEmail: { default: '', valid: () => true },
  start: { default: '', valid: validListDate }, end: { default: '', valid: validListDate },
  sortBy: listChoice(['createdAt', 'totalAmount']), sortOrder: listChoice(['desc', 'asc']),
  page: { default: '1', valid: value => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) },
  pageSize: listChoice(['20', '50', '100']),
};
type OrderFilter = Pick<PaginationParams, 'status' | 'statuses' | 'classification' | 'search' | 'paymentStatus' | 'paymentReview' | 'createdFrom' | 'createdTo' | 'customerId'>;
export type OrderListQuery = OrderFilter & {
  sortBy: 'createdAt' | 'totalAmount'; sortOrder: 'asc' | 'desc';
};
export function orderListFilter(state: ListState): OrderFilter {
  const statuses = orderStatusSelection(state.statuses).join(',');
  const classification = orderClassifications.find(value => value === state.classification);
  return {
    status: statuses || state.status === 'All' ? undefined : state.status,
    ...(statuses ? { statuses } : {}),
    ...(classification ? { classification } : {}),
    search: state.search,
    customerId: state.customerId || undefined,
    paymentStatus: ['paid', 'unpaid', 'refunded'].includes(state.payment) ? state.payment.toUpperCase() as OrderListQuery['paymentStatus'] : undefined,
    paymentReview: state.payment === 'review' ? 'required' : undefined,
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
