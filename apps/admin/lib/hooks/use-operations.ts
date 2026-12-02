/**
 * Admin Operations, Analytics & Growth React Query hooks — staff RBAC,
 * dashboard, redemptions, game stats, traffic, inventory forecasting, health,
 * error tracking, promotions, and SEO redirects.
 */

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useT } from 'shared/src/i18n/react';
import {
  redemptionsApi,
  dashboardApi,
  inventoryApi,
  healthApi,
  errorsApi,
  promotionsApi,
  redirectsApi,
  staffApi,
  gameStatsApi,
  trafficApi,
  settingsApi,
  TRAFFIC_COLLECTION_SETTING,
  unwrapApiResponse,
  type DashboardRangeQuery,
  type InventoryStatsData,
  type SeoRedirect,
  type Promotion,
  type PromotionForm as PromotionFormData,
  type StaffCreatePayload,
  type StaffMutationPayload,
  type GameStatsDay,
  type GameStatsGame,
  type GameStatsOverview,
  type GameStatsRangeDays,
  type TrafficBreakdown,
  type TrafficChannel,
  type TrafficDimension,
  type TrafficPeriod,
  type TrafficRangeDays,
  type TrafficReport,
  type TrafficRules,
} from '../api';
import type { DashboardStats } from '../types';
import { createCrudHooks, type CrudPaginationParams } from './crud-factory';
import { queryKeys, useLocalizedApiFeedback } from './use-query-helpers';

// Redemption code hooks (native coupon plugin)
export function useRedemptionCodes() {
  return useQuery({
    queryKey: queryKeys.redemptionCodes,
    queryFn: async () => {
      const response = await redemptionsApi.list();
      const data = unwrapApiResponse(response);
      return data.items || [];
    },
    staleTime: 60 * 1000,
  });
}

// Game Stats hooks (native game-stats plugin). "Online" is a live figure, so the
// overview refreshes on its own; the per-day reports move once a day at most.
const GAME_STATS_LIVE_REFETCH_MS = 30 * 1000;

export function useGameStatsOverview() {
  return useQuery({
    queryKey: queryKeys.gameStatsOverview,
    queryFn: async () => {
      const response = await gameStatsApi.overview();
      return unwrapApiResponse<GameStatsOverview>(response);
    },
    refetchInterval: GAME_STATS_LIVE_REFETCH_MS,
    staleTime: 10 * 1000,
    retry: false,
  });
}

export function useGameStatsTimeseries(days: GameStatsRangeDays) {
  return useQuery({
    queryKey: queryKeys.gameStatsTimeseries(days),
    queryFn: async () => {
      const response = await gameStatsApi.timeseries(days);
      return unwrapApiResponse<{ days: number; items: GameStatsDay[] }>(response);
    },
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

export function useGameStatsGames(days: GameStatsRangeDays) {
  return useQuery({
    queryKey: queryKeys.gameStatsGames(days),
    queryFn: async () => {
      const response = await gameStatsApi.games(days);
      return unwrapApiResponse<{ days: number; today: string; fromDay: string; items: GameStatsGame[] }>(response);
    },
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

// Traffic Analytics hooks (core collection). The reports move as visitors
// arrive; a minute is fresh enough for them and cheap on the API.
const TRAFFIC_STALE_MS = 60 * 1000;

/** The last `days` whole days in the viewer's zone. */
export function trafficPeriod(days: TrafficRangeDays, now = new Date()): TrafficPeriod {
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const start = new Date(end);
  start.setDate(start.getDate() - (days - 1));
  const dayKey = (date: Date) =>
    `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, '0')}${String(date.getDate()).padStart(2, '0')}`;
  return { from: dayKey(start), to: dayKey(end), tz: -now.getTimezoneOffset() };
}

const periodQuery = (days: TrafficRangeDays, host: string | null) => {
  const period = trafficPeriod(days);
  return host ? { ...period, host } : period;
};

export function useTrafficReport(days: TrafficRangeDays, host: string | null) {
  return useQuery({
    queryKey: queryKeys.trafficReport(days, host),
    queryFn: async () => unwrapApiResponse<TrafficReport>(await trafficApi.report(periodQuery(days, host))),
    staleTime: TRAFFIC_STALE_MS,
    retry: false,
  });
}

export function useTrafficBreakdown(
  dimension: TrafficDimension,
  days: TrafficRangeDays,
  options: { channel?: TrafficChannel | null; host?: string | null; limit?: number; offset?: number } = {},
) {
  const channel = options.channel ?? null;
  const host = options.host ?? null;
  return useQuery({
    queryKey: queryKeys.trafficBreakdown(dimension, days, channel, host),
    queryFn: async () => unwrapApiResponse<TrafficBreakdown>(
      await trafficApi.breakdown(dimension, {
        ...periodQuery(days, host),
        ...(channel ? { channel } : {}),
        limit: options.limit ?? 200,
        offset: options.offset ?? 0,
      }),
    ),
    staleTime: TRAFFIC_STALE_MS,
    retry: false,
  });
}

export function useTrafficRules() {
  return useQuery({
    queryKey: queryKeys.trafficRules,
    queryFn: async () => unwrapApiResponse<TrafficRules>(await trafficApi.rules()),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });
}

/** Whether the merchant paused page-view collection; on until they do. */
export function useTrafficCollectionPaused() {
  const queryClient = useQueryClient();
  const paused = useQuery({
    queryKey: queryKeys.trafficSwitch,
    queryFn: async () => unwrapApiResponse<Record<string, unknown>>(await settingsApi.getAll())[TRAFFIC_COLLECTION_SETTING] === false,
    staleTime: 30 * 1000,
    retry: false,
  });
  const setPaused = useMutation({
    mutationFn: async (next: boolean) => {
      const response = await settingsApi.batchUpdate({ [TRAFFIC_COLLECTION_SETTING]: !next });
      if (!response.success) throw new Error('Could not change the traffic collection switch');
      return next;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['traffic'] });
    },
  });
  return { paused, setPaused };
}


// ============================================================
// Staff management hooks (Admin RBAC)
// ============================================================

export function useStaff(params: {
  page?: number;
  limit?: number;
  search?: string;
  role?: string;
  status?: string;
} = {}) {
  return useQuery({
    queryKey: [...queryKeys.staff, params],
    queryFn: async () => {
      const response = await staffApi.getAll(params);
      const data = unwrapApiResponse(response);
      return {
        data: data.items || [],
        pagination: {
          page: data.page || 1,
          limit: data.limit || 20,
          total: data.total || 0,
          totalPages: data.totalPages || 0,
        },
      };
    },
    staleTime: 60 * 1000,
  });
}

export function useStaffMember(userId: string) {
  return useQuery({
    queryKey: queryKeys.staffMember(userId),
    queryFn: async () => {
      const response = await staffApi.getByUserId(userId);
      return unwrapApiResponse(response);
    },
    enabled: Boolean(userId),
  });
}

export function useStaffRoles() {
  return useQuery({
    queryKey: queryKeys.staffRoles,
    queryFn: async () => {
      const response = await staffApi.getRoles();
      return unwrapApiResponse(response);
    },
    staleTime: 10 * 60 * 1000,
  });
}

export function useStaffPermissions() {
  return useQuery({
    queryKey: queryKeys.staffPermissions,
    queryFn: async () => {
      const response = await staffApi.getPermissions();
      return unwrapApiResponse(response);
    },
    staleTime: 10 * 60 * 1000,
  });
}

export function useStaffAuditLogs(userId: string, page = 1, limit = 20) {
  return useQuery({
    queryKey: queryKeys.staffAuditLogs(userId, page, limit),
    queryFn: async () => {
      const response = await staffApi.getAuditLogs(userId, page, limit);
      const data = unwrapApiResponse(response);
      return {
        data: data.items || [],
        pagination: {
          page: data.page || 1,
          limit: data.limit || 20,
          total: data.total || 0,
          totalPages: data.totalPages || 0,
        },
      };
    },
    enabled: Boolean(userId),
  });
}

export function useCreateStaff() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (data: StaffCreatePayload) => {
      const response = await staffApi.create(data);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.staff, exact: false });
      toast.success(getText('merchant.toast.staffMemberCreatedSuccessfully', 'Staff member created successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useUpdateStaff() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ userId, data }: { userId: string; data: StaffMutationPayload }) => {
      const response = await staffApi.update(userId, data);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { userId }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.staff, exact: false });
      queryClient.invalidateQueries({ queryKey: queryKeys.staffMember(userId) });
      toast.success(getText('merchant.toast.staffMemberUpdatedSuccessfully', 'Staff member updated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useRemoveStaff() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (userId: string) => {
      const response = await staffApi.remove(userId);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, userId) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.staff, exact: false });
      queryClient.removeQueries({ queryKey: queryKeys.staffMember(userId) });
      toast.success(getText('merchant.toast.staffAccessRemoved', 'Staff access removed'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useResendStaffInvite() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (userId: string) => {
      const response = await staffApi.resendInvite(userId);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, userId) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.staffMember(userId) });
      toast.success(getText('merchant.toast.invitationEmailSent', 'Invitation email sent'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Dashboard hooks
export function useDashboardStats() {
  // Deprecated: migrating to useAdminDashboard
  return useQuery({
    queryKey: queryKeys.dashboardStats,
    queryFn: async () => {
      const response = await dashboardApi.get();
      const data = unwrapApiResponse(response);
      if (!data) return null;

      const stats: DashboardStats = {
        ...data.metrics,
        ordersByStatus: data.ordersByStatus,
        recentOrders: data.recentOrders,
      };
      return stats;
    },
    staleTime: 1 * 60 * 1000, // 1 minute
    refetchInterval: 5 * 60 * 1000, // Refetch every 5 minutes
    enabled: false, // Disable by default to prevent unwanted calls
  });
}

export function useAdminDashboard(range?: DashboardRangeQuery) {
  return useQuery({
    queryKey: [...queryKeys.adminDashboard, range ?? 'default'],
    queryFn: async () => {
      const response = await dashboardApi.get(range);
      return unwrapApiResponse(response);
    },
    staleTime: 1 * 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
  });
}

export function useSalesStats(period: string = '30d') {
  return useQuery({
    queryKey: queryKeys.salesStats(period),
    queryFn: async () => {
      const response = await dashboardApi.get();
      const data = unwrapApiResponse(response);
      if (!data) return null;

      const stats: DashboardStats = {
        ...data.metrics,
        ordersByStatus: data.ordersByStatus,
        recentOrders: data.recentOrders,
      };
      return stats;
    },
    staleTime: 2 * 60 * 1000, // 2 minutes
  });
}

// ==================== Inventory Forecasting Hooks ====================

// Get aggregated inventory dashboard data
export function useInventoryDashboard(params: {
  page?: number;
  limit?: number;
  status?: 'ACTIVE' | 'DISMISSED' | 'RESOLVED';
  productId?: string;
  variantId?: string;
} = {}) {
  return useQuery({
    queryKey: [...queryKeys.inventoryDashboard, params],
    queryFn: async () => {
      const response = await inventoryApi.getDashboard(params);
      return unwrapApiResponse(response);
    },
    staleTime: 2 * 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
  });
}

export function useInventoryStats() {
  return useQuery({
    queryKey: queryKeys.inventoryStats,
    queryFn: async () => {
      const response = await inventoryApi.getStats();
      return unwrapApiResponse(response) as InventoryStatsData;
    },
    staleTime: 2 * 60 * 1000,
    refetchInterval: 5 * 60 * 1000,
  });
}

// Generate forecast mutation
export function useGenerateForecast() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (data: {
      productId: string;
      variantId: string;
      days?: number;
      historicalDays?: number;
    }) => {
      const response = await inventoryApi.generateForecast(data);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryDashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryStats });
      toast.success(getText('merchant.toast.forecastGeneratedSuccessfully', 'Forecast generated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useRecomputeAllForecasts() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (data?: { days?: number; historicalDays?: number }) => {
      const response = await inventoryApi.recomputeAll(data);
      return unwrapApiResponse(response);
    },
    onSuccess: (result: any) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryDashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryStats });

      const processed = result?.processedSkus ?? 0;
      const failed = result?.failedSkus ?? 0;
      toast.success(`Recompute finished: ${processed} SKUs processed, ${failed} failed`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Dismiss alert mutation
export function useDismissAlert() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ id, reason }: { id: string; reason?: string }) => {
      const response = await inventoryApi.dismissAlert(id, reason);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryDashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryStats });
      toast.success(getText('merchant.toast.alertDismissedSuccessfully', 'Alert dismissed successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Resolve alert mutation
export function useResolveAlert() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (id: string) => {
      const response = await inventoryApi.resolveAlert(id);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryDashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryStats });
      toast.success(getText('merchant.toast.alertResolvedSuccessfully', 'Alert resolved successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Update alert status mutation
export function useUpdateAlertStatus() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({
      id,
      status,
      reason,
    }: {
      id: string;
      status: 'ACTIVE' | 'DISMISSED' | 'RESOLVED';
      reason?: string;
    }) => {
      const response = await inventoryApi.updateAlertStatus(id, status, reason);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryDashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryStats });
      toast.success(getText('merchant.toast.alertStatusUpdatedSuccessfully', 'Alert status updated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Check and create alerts mutation
export function useCheckAlerts() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ productId, variantId }: { productId: string; variantId: string }) => {
      const response = await inventoryApi.checkAndCreateAlerts(productId, variantId);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryDashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryStats });
      toast.success(getText('merchant.toast.alertsUpdatedSuccessfully', 'Alerts updated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Record forecast accuracy mutation
export function useRecordAccuracy() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ forecastId, actualDemand }: { forecastId: string; actualDemand: number }) => {
      const response = await inventoryApi.recordAccuracy(forecastId, actualDemand);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryDashboard });
      queryClient.invalidateQueries({ queryKey: queryKeys.inventoryStats });

      toast.success(getText('merchant.toast.forecastAccuracyRecordedSuccessfully', 'Forecast accuracy recorded successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// ==================== Health Monitoring Hooks ====================

const healthQueryKeys = {
  metrics: ['health-metrics'] as const,
  summary: ['health-summary'] as const,
};

export function useHealthMetrics() {
  return useQuery({
    queryKey: healthQueryKeys.metrics,
    queryFn: async () => {
      const response = await healthApi.getMetrics();
      return unwrapApiResponse(response);
    },
    staleTime: 30 * 1000, // 30 seconds
    refetchInterval: 60 * 1000, // Refetch every minute
  });
}

export function useHealthSummary() {
  return useQuery({
    queryKey: healthQueryKeys.summary,
    queryFn: async () => {
      const response = await healthApi.getSummary();
      return unwrapApiResponse(response);
    },
    staleTime: 30 * 1000,
    refetchInterval: 60 * 1000,
  });
}

// ==================== Error Tracking Hooks ====================

const errorQueryKeys = {
  all: ['errors'] as const,
  list: (params?: any) => ['errors', 'list', params] as const,
  detail: (id: string) => ['errors', id] as const,
  stats: ['errors', 'stats'] as const,
};

export function useErrors(params: {
  page?: number;
  limit?: number;
  search?: string;
  severity?: string;
  resolved?: boolean;
  startDate?: string;
  endDate?: string;
  sortBy?: string;
  sortOrder?: string;
} = {}) {
  return useQuery({
    queryKey: errorQueryKeys.list(params),
    queryFn: async (): Promise<{ data: any[]; pagination: { page: number; limit: number; total: number; totalPages: number } }> => {
      const response = await errorsApi.getAll(params);
      const data = unwrapApiResponse(response);
      // Transform PageResult to PaginatedResponse format
      if (data.items && typeof data.total === 'number') {
        return {
          data: data.items,
          pagination: {
            page: params.page || 1,
            limit: params.limit || 10,
            total: data.total,
            totalPages: Math.ceil(data.total / (params.limit || 10)),
          },
        };
      }
      return data as any;
    },
    staleTime: 1 * 60 * 1000, // 1 minute
  });
}

export function useError(id: string) {
  return useQuery({
    queryKey: errorQueryKeys.detail(id),
    queryFn: async () => {
      const response = await errorsApi.getById(id);
      return unwrapApiResponse(response);
    },
    enabled: !!id,
  });
}

export function useErrorStats() {
  return useQuery({
    queryKey: errorQueryKeys.stats,
    queryFn: async () => {
      const response = await errorsApi.getStats();
      return unwrapApiResponse(response);
    },
    staleTime: 2 * 60 * 1000, // 2 minutes
  });
}

export function useResolveError() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async ({ id, resolved }: { id: string; resolved: boolean }) => {
      const response = resolved
        ? await errorsApi.resolve(id)
        : await errorsApi.unresolve(id);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: errorQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: errorQueryKeys.detail(id) });
      queryClient.invalidateQueries({ queryKey: errorQueryKeys.stats });
      toast.success(getText('merchant.toast.errorStatusUpdatedSuccessfully', 'Error status updated successfully'));
    },
    onError: (error: Error) => {
      toast.error(error.message || 'Failed to update error status');
    },
  });
}


// ==================== Promotions Hooks ====================

const promotionHooks = createCrudHooks<Promotion, Promotion, PromotionFormData, Partial<PromotionFormData>>({
  resource: 'promotions',
  api: {
    getAll: async (params?: CrudPaginationParams) => {
      return promotionsApi.getAll(params?.page, params?.limit, params?.search, params?.type);
    },
    getById: (id: string) => promotionsApi.getById(id),
    create: (data: PromotionFormData) => promotionsApi.create(data),
    update: (id: string, data: Partial<PromotionFormData>) => promotionsApi.update(id, data),
    delete: (id: string) => promotionsApi.delete(id),
  },
  messages: {
    createSuccess: 'Promotion created successfully',
    updateSuccess: 'Promotion updated successfully',
    deleteSuccess: 'Promotion deleted successfully',
  },
  staleTime: 5 * 60 * 1000,
});

export const usePromotion = promotionHooks.useDetail;
export const useCreatePromotion = promotionHooks.useCreate;
export const useUpdatePromotion = promotionHooks.useUpdate;
export const useDeletePromotion = promotionHooks.useDelete;

// ==================== SEO Redirects Hooks ====================

const redirectHooks = createCrudHooks<SeoRedirect, SeoRedirect, { fromPath: string; toPath: string; statusCode?: number; isActive?: boolean }, Partial<SeoRedirect>>({
  resource: 'redirects',
  api: {
    getAll: async (params?: CrudPaginationParams) => {
      return redirectsApi.getAll(params?.page, params?.limit, params?.search);
    },
    getById: (id: string) => redirectsApi.getById(id),
    create: (data: { fromPath: string; toPath: string; statusCode?: number; isActive?: boolean }) => redirectsApi.create(data),
    update: (id: string, data: Partial<SeoRedirect>) => redirectsApi.update(id, data),
    delete: (id: string) => redirectsApi.delete(id),
  },
  messages: {
    createSuccess: 'Redirect created successfully',
    updateSuccess: 'Redirect updated successfully',
    deleteSuccess: 'Redirect deleted successfully',
  },
  staleTime: 5 * 60 * 1000,
});

export const useRedirects = redirectHooks.useList;
export const useCreateRedirect = redirectHooks.useCreate;
export const useUpdateRedirect = redirectHooks.useUpdate;
export const useDeleteRedirect = redirectHooks.useDelete;
