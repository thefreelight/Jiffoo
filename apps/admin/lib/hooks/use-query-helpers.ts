/**
 * Shared React Query keys, pagination types, and localized feedback helpers for Admin hooks.
 */

import { useT } from 'shared/src/i18n/react';
import { resolveApiErrorMessage } from '../error-utils';
import type { TrafficChannel, TrafficDimension } from '../api/analytics';

// Re-export CRUD factory for convenience
export { createCrudHooks } from './crud-factory';
export type {
  CrudPaginationParams,
  PaginatedResponse,
  CrudApiMethods,
  CrudFactoryConfig,
  CrudHooks,
} from './crud-factory';

// Extra type definitions
export interface PaginatedApiResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

// Re-export types for convenience
export type { DashboardStats, Product, Order, OrderDetail, User, OrderItem, OrderDetailItem } from '../types';
export type { ErrorLog, ErrorListParams } from '../types';
export type { SeoRedirect, Promotion, PromotionForm } from '../api';

// Query keys
export const queryKeys = {
  products: ['products'] as const,
  product: (id: string) => ['products', id] as const,
  productExternalSource: (id: string) => ['products', id, 'external-source'] as const,
  orders: ['orders'] as const,
  order: (id: string) => ['orders', id] as const,
  orderStats: ['order-stats'] as const,
  users: ['users'] as const,
  user: (id: string) => ['users', id] as const,
  userStats: ['user-stats'] as const,
  staff: ['staff'] as const,
  staffMember: (userId: string) => ['staff', userId] as const,
  staffRoles: ['staff-roles'] as const,
  staffPermissions: ['staff-permissions'] as const,
  staffAuditLogs: (userId: string, page: number, limit: number) => ['staff', userId, 'audit', page, limit] as const,
  dashboardStats: ['dashboard-stats'] as const,
  redemptionCodes: ['redemption-codes'] as const,
  gameStatsOverview: ['game-stats', 'overview'] as const,
  gameStatsTimeseries: (days: number) => ['game-stats', 'timeseries', days] as const,
  gameStatsGames: (days: number) => ['game-stats', 'games', days] as const,
  trafficReport: (days: number, host: string | null) => ['traffic', 'report', days, host] as const,
  trafficBreakdown: (dimension: TrafficDimension, days: number, channel: TrafficChannel | null, host: string | null) =>
    ['traffic', 'breakdown', dimension, days, channel, host] as const,
  trafficRules: ['traffic', 'rules'] as const,
  trafficSwitch: ['traffic', 'switch'] as const,
  salesStats: (period: string) => ['sales-stats', period] as const,
  productStats: ['product-stats'] as const,
  adminDashboard: ['admin-dashboard'] as const,

  inventoryDashboard: ['inventory-dashboard'] as const,
  inventoryStats: ['inventory-stats'] as const,
  accountProfile: ['account-profile'] as const,
};

export function useLocalizedApiFeedback() {
  const t = useT();

  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const getErrorMessage = (
    error: unknown,
    fallbackKey: string = 'common.errors.general',
    fallbackText: string = 'Something went wrong. Please try again.'
  ): string => {
    return resolveApiErrorMessage(error, t, fallbackKey, fallbackText);
  };

  return { getText, getErrorMessage };
}
