/**
 * React Query hooks for API data fetching
 *
 * Uses unified DashboardStats type from types.ts
 */

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { apiClient, PaginationParams, productsApi, ordersApi, redemptionsApi, usersApi, pluginsApi, themesApi, marketApi, managedPackageApi, platformConnectionApi, uploadApi, dashboardApi, inventoryApi, accountApi, authApi, healthApi, errorsApi, promotionsApi, redirectsApi, staffApi, gameStatsApi, trafficApi, settingsApi, TRAFFIC_COLLECTION_SETTING, unwrapApiResponse, isAdminApiError, ProductStatsData, type DashboardRangeQuery, OrderStatsData, UserStatsData, InventoryStatsData, type SeoRedirect, type Promotion, type PromotionForm as PromotionFormData, type StaffCreatePayload, type StaffMutationPayload } from '../api';
import { toast } from 'sonner';
import { ProductForm, DashboardStats, Product, Order, OrderDetail, User, OrderItem, ThemeMeta, ActiveTheme, HealthMetricsResponse, HealthSummaryResponse, ErrorLog, ErrorListParams } from '../types';
import { PageResult } from 'shared';
import type {
  GameStatsDay,
  GameStatsGame,
  GameStatsOverview,
  GameStatsRangeDays,
  TrafficBreakdown,
  TrafficChannel,
  TrafficDimension,
  TrafficPeriod,
  TrafficRangeDays,
  TrafficReport,
  TrafficRules,
} from '../api';
import { cardConnectApi, type CustomerCard } from '../api';
import { UseQueryResult } from '@tanstack/react-query';
import { useT } from 'shared/src/i18n/react';
import { useAuthStore } from '../store';
import { resolveApiErrorMessage } from '../error-utils';
import { createCrudHooks, CrudPaginationParams } from './crud-factory';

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

function useLocalizedApiFeedback() {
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

// Products hooks
export function useProducts(params: PaginationParams = {}) {
  return useQuery({
    queryKey: [...queryKeys.products, params],
    queryFn: async () => {
      const response = await productsApi.getAll(params.page, params.limit, params.search, (params as any).productType);
      const data = unwrapApiResponse(response);

      // Adapt PageResult to frontend pagination structure
      return {
        data: data.items || [],
        pagination: {
          page: data.page || 1,
          limit: data.limit || 10,
          total: data.total || 0,
          totalPages: data.totalPages || 0,
        }
      };
    },
    staleTime: 5 * 60 * 1000,
  });
}

export function useProduct(id: string) {
  return useQuery({
    queryKey: queryKeys.product(id),
    queryFn: async () => {
      const response = await productsApi.getById(id);
      return unwrapApiResponse(response);
    },
    enabled: !!id,
  });
}

export function useProductExternalSource(id: string) {
  return useQuery({
    queryKey: queryKeys.productExternalSource(id),
    queryFn: async () => {
      const response = await productsApi.getExternalSource(id);
      return unwrapApiResponse(response);
    },
    enabled: !!id,
  });
}

export function useCreateProduct() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (productData: Partial<Product>) => {
      const response = await productsApi.create(productData as unknown as ProductForm);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      // Clear all product related query cache
      queryClient.invalidateQueries({
        queryKey: queryKeys.products,
        exact: false
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.productStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      queryClient.refetchQueries({
        queryKey: queryKeys.products,
        exact: false
      });
      toast.success(getText('merchant.toast.productCreatedSuccessfully', 'Product created successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useUpdateProductDescription() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ id, description }: { id: string; description: string }) => {
      const response = await productsApi.updateDescription(id, description);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.products,
        exact: false
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.product(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.productStats });
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

/** Saves the name the storefront shows for a native-catalog product; an empty name resets it to the synced one. */
export function useUpdateProductName() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) => {
      const response = await productsApi.updateName(id, name);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.products, exact: false });
      queryClient.invalidateQueries({ queryKey: queryKeys.product(id) });
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useUpdateProduct() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: Partial<Product> }) => {
      const response = await productsApi.update(id, data as Record<string, unknown>);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.products,
        exact: false
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.product(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.productStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      toast.success(getText('merchant.toast.productUpdatedSuccessfully', 'Product updated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useAcknowledgeProductSourceChanges() {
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
      const response = await productsApi.acknowledgeSourceChanges(id);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, id) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.product(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.productExternalSource(id) });
      queryClient.invalidateQueries({
        queryKey: queryKeys.products,
        exact: false,
      });
      toast.success(getText('merchant.toast.sourceChangesAcknowledged', 'Source changes acknowledged'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useAcknowledgeVariantSourceChange() {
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
      const response = await productsApi.acknowledgeVariantSourceChange(productId, variantId);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { productId }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.product(productId) });
      queryClient.invalidateQueries({ queryKey: queryKeys.productExternalSource(productId) });
      queryClient.invalidateQueries({
        queryKey: queryKeys.products,
        exact: false,
      });
      toast.success(getText('merchant.toast.variantSourceChangeAcknowledged', 'Variant source change acknowledged'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useDeleteProduct() {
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
      const response = await productsApi.delete(id);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, deletedId) => {
      // Clear all product related query cache
      queryClient.invalidateQueries({
        queryKey: queryKeys.products,
        exact: false // This will match all query keys starting with ['products']
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.productStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      // Remove specific product cache
      queryClient.removeQueries({
        queryKey: queryKeys.product(deletedId)
      });
      // Force refetch product list
      queryClient.refetchQueries({
        queryKey: queryKeys.products,
        exact: false
      });
      toast.success(getText('merchant.toast.productDeletedSuccessfully', 'Product deleted successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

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

// Orders hooks
export function useOrders(params: PaginationParams = {}) {
  return useQuery({
    queryKey: [...queryKeys.orders, params],
    queryFn: async () => {
      const response = await ordersApi.getAll(params.page, params.limit, params.status, params.search);
      const data = unwrapApiResponse(response);
      return {
        data: data.items || [],
        pagination: {
          page: data.page || 1,
          limit: data.limit || 10,
          total: data.total || 0,
          totalPages: data.totalPages || 0,
        }
      };
    },
    staleTime: 2 * 60 * 1000,
  });
}

export function useOrderStats() {
  return useQuery({
    queryKey: queryKeys.orderStats,
    queryFn: async () => {
      const response = await ordersApi.getStats();
      return unwrapApiResponse(response) as OrderStatsData;
    },
    staleTime: 2 * 60 * 1000,
  });
}

export function useOrder(id: string) {
  return useQuery({
    queryKey: queryKeys.order(id),
    queryFn: async () => {
      const response = await ordersApi.getById(id);
      return unwrapApiResponse(response);
    },
    enabled: !!id,
  });
}

export function useUpdateOrderItemFulfillment() {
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
      itemId,
      data,
    }: {
      id: string;
      itemId: string;
      data: { fulfillmentStatus?: string; fulfillmentData?: Record<string, unknown> | null };
    }) => {
      const response = await ordersApi.updateItemFulfillment(id, itemId, data);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.orders });
      queryClient.invalidateQueries({ queryKey: queryKeys.orderStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      toast.success(getText('merchant.toast.fulfillmentPayloadUpdatedSuccessfully', 'Fulfillment payload updated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useUpdateOrderStatus() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ id, status }: { id: string; status: string }) => {
      const response = await ordersApi.updateStatus(id, status);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.orders });
      queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.orderStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      toast.success(getText('merchant.toast.orderStatusUpdatedSuccessfully', 'Order status updated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useCancelOrder() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ id, cancelReason }: { id: string; cancelReason: string }) => {
      const response = await ordersApi.cancelOrder(id, cancelReason);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.orders });
      queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.orderStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      toast.success(getText('merchant.toast.orderCancelledSuccessfully', 'Order cancelled successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useRefundOrder() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: { reason?: string; idempotencyKey: string } }) => {
      const response = await ordersApi.refundOrder(id, data);
      return unwrapApiResponse(response);
    },
    onSuccess: (order, { id }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.orders });
      queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.orderStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      // A card refund is confirmed by the payment provider a moment after it is asked for; the order shows as
      // refunded then. It is not said to be refunded before it is.
      if ((order as { refundPending?: boolean } | undefined)?.refundPending) {
        toast.success(getText('merchant.toast.refundSubmittedTheOrderShowsAs', 'Refund submitted. The order shows as refunded once the payment provider confirms it, usually within a few minutes.'));
      } else {
        toast.success(getText('merchant.toast.orderRefundedSuccessfully', 'Order refunded successfully'));
      }
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Re-drive automated BOSS provisioning on a paid eSIM order. Errors carry
// the upstream reason (409 unverified / 502 failed) and surface via toast.
export function useRedeliverEsim() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (id: string) => {
      const response = await ordersApi.redeliverEsim(id);
      return unwrapApiResponse(response);
    },
    onSuccess: (data, id) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.orders });
      queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.orderStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      if (data?.esimFulfillment?.status === 'completed') toast.success('eSIM 自动发货已重新触发并完成');
      else if (data?.triggered) toast.success('eSIM 自动发货已重新触发');
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useShipOrder() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ id, data }: {
      id: string;
      data: {
        carrier: string;
        trackingNumber: string;
        items?: Array<{ orderItemId: string; quantity: number }>;
      };
    }) => {
      const response = await ordersApi.shipOrder(id, data);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.orders });
      queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.orderStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      toast.success(getText('merchant.toast.orderMarkedAsShipped', 'Order marked as shipped'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Manual fulfilment by an administrator, for any order that is not cancelled
// — paid or not. A BOSS eSIM order is ordered upstream (a note is all it
// takes); physical goods also take a carrier and tracking number. The note,
// the actor and the before/after status are recorded on the order.
export function useFulfillOrder() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ id, data }: {
      id: string;
      data: { note?: string; carrier?: string; carrierCode?: string; trackingNumber?: string; trackingUrl?: string; scope?: 'domestic' | 'international' };
    }) => {
      const response = await ordersApi.fulfillOrder(id, data);
      return unwrapApiResponse(response);
    },
    onSuccess: (data, { id }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.orders });
      queryClient.invalidateQueries({ queryKey: queryKeys.order(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.orderStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      toast.success(data?.status === 'SHIPPED'
        ? getText('merchant.orders.ship.shippedToast', 'Order issued by hand')
        : getText('merchant.orders.ship.esimIssuedToast', 'Issued by hand: the eSIM is being provisioned'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Users hooks
export function useUsers(params: PaginationParams = {}) {
  return useQuery({
    queryKey: [...queryKeys.users, params],
    queryFn: async () => {
      const response = await usersApi.getAll(params);
      const data = unwrapApiResponse(response);
      return {
        data: (data.items as unknown as User[]) || [],
        pagination: {
          page: data.page || 1,
          limit: data.limit || 10,
          total: data.total || 0,
          totalPages: data.totalPages || 0,
        }
      };
    },
    staleTime: 5 * 60 * 1000,
  });
}

export function useUserStats() {
  return useQuery({
    queryKey: queryKeys.userStats,
    queryFn: async () => {
      const response = await usersApi.getStats();
      return unwrapApiResponse(response) as UserStatsData;
    },
    staleTime: 5 * 60 * 1000,
  });
}

export function useUser(id: string) {
  return useQuery({
    queryKey: queryKeys.user(id),
    queryFn: async () => {
      const response = await usersApi.getById(id);
      return unwrapApiResponse(response) as unknown as User;
    },
    enabled: !!id,
  });
}

/** A customer's cards and the plans on them. Errors (404) while the
 *  card-connect plugin is not enabled: the customer page shows nothing then. */
export function useCustomerCards(userId: string) {
  return useQuery({
    queryKey: ['customers', userId, 'cards'] as const,
    queryFn: async () => {
      const response = await cardConnectApi.getCustomerCards(userId);
      return (unwrapApiResponse(response) as unknown as { items: CustomerCard[] }).items;
    },
    enabled: !!userId,
    retry: false,
  });
}

export function useDeleteUser() {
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
      const response = await usersApi.delete(id);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, deletedId) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.users,
        exact: false
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.userStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      queryClient.removeQueries({
        queryKey: queryKeys.user(deletedId)
      });
      queryClient.refetchQueries({
        queryKey: queryKeys.users,
        exact: false
      });
      toast.success(getText('merchant.toast.userDeletedSuccessfully', 'User deleted successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useUpdateUser() {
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
      data,
    }: {
      id: string;
      data: {
        username?: string;
        role?: string;
        avatar?: string;
        isActive?: boolean;
      };
    }) => {
      const response = await usersApi.update(id, data);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, { id }) => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.users,
        exact: false,
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.user(id) });
      queryClient.invalidateQueries({ queryKey: queryKeys.userStats });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      toast.success(getText('merchant.toast.userUpdatedSuccessfully', 'User updated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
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

export function useProductStats() {
  return useQuery({
    queryKey: queryKeys.productStats,
    queryFn: async () => {
      const response = await productsApi.getStats();
      return unwrapApiResponse(response) as ProductStatsData;
    },
    staleTime: 5 * 60 * 1000, // 5 minutes
  });
}

export function useCategories() {
  return useQuery({
    queryKey: ['categories'],
    queryFn: async () => {
      const response = await productsApi.getCategories();
      const data = unwrapApiResponse(response);
      return data.items || [];
    },
  });
}

// Upload hooks
export function useUploadProductImage() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (file: File) => {
      const response = await uploadApi.uploadProductImage(file);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      toast.success(getText('merchant.toast.imageUploadedSuccessfully', 'Image uploaded successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useUploadAvatar() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (file: File) => {
      const response = await uploadApi.uploadAvatar(file);
      return unwrapApiResponse(response);
    },
    onSuccess: (result) => {
      const { user, updateUser } = useAuthStore.getState();
      if (user && result?.url) {
        updateUser({
          ...user,
          avatar: result.url,
        });
      }
      queryClient.invalidateQueries({ queryKey: queryKeys.accountProfile });
      toast.success(getText('merchant.toast.avatarUploadedSuccessfully', 'Avatar uploaded successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useAccountProfile() {
  return useQuery({
    queryKey: queryKeys.accountProfile,
    queryFn: async () => {
      const response = await accountApi.getProfile();
      return unwrapApiResponse(response);
    },
  });
}

export function useUpdateAccountProfile() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (data: { username?: string; avatar?: string }) => {
      const response = await accountApi.updateProfile(data);
      return unwrapApiResponse(response);
    },
    onSuccess: (updatedProfile) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.accountProfile });
      const { user, updateUser } = useAuthStore.getState();
      if (user) {
        updateUser({
          ...user,
          username: updatedProfile.username ?? user.username,
          avatar: updatedProfile.avatar ?? user.avatar,
          updatedAt: updatedProfile.updatedAt ?? user.updatedAt,
        });
      }
      toast.success(getText('merchant.toast.profileUpdatedSuccessfully', 'Profile updated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useUpdateAccountEmail() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ newEmail, currentPassword }: { newEmail: string; currentPassword: string }) => {
      const response = await accountApi.updateEmail(newEmail, currentPassword);
      return unwrapApiResponse(response);
    },
    onSuccess: (updatedProfile) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.accountProfile });
      const { user, updateUser } = useAuthStore.getState();
      if (user) {
        updateUser({
          ...user,
          email: updatedProfile.email ?? user.email,
          updatedAt: updatedProfile.updatedAt ?? user.updatedAt,
        });
      }
      toast.success(getText('merchant.toast.emailUpdatedSuccessfully', 'Email updated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useChangePassword() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ currentPassword, newPassword }: { currentPassword: string; newPassword: string }) => {
      const response = await authApi.changePassword(currentPassword, newPassword);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      const { user, updateUser } = useAuthStore.getState();
      if (user) {
        updateUser({
          ...user,
          requiresPasswordRotation: false,
        });
      }
      toast.success(getText('merchant.toast.passwordChangedSuccessfully', 'Password changed successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Stock management hooks REMOVED per Alpha Gate

// Order statistics hook removed. Migrated to useAdminDashboard.


// ==================== Plugin Hooks ====================

// Query keys for plugins
const pluginQueryKeys = {
  all: ['plugins'] as const,
  installed: (params?: any) => [...pluginQueryKeys.all, 'installed', params] as const,
  config: (slug: string) => [...pluginQueryKeys.all, 'config', slug] as const,
  instances: (slug: string) => [...pluginQueryKeys.all, 'instances', slug] as const,
};

const pluginTokenQueryKeys = {
  all: ['plugin-token'] as const,
  status: (slug: string, installationId: string) => [...pluginTokenQueryKeys.all, slug, installationId, 'status'] as const,
};

const marketQueryKeys = {
  all: ['official-catalog'] as const,
};

const platformConnectionQueryKeys = {
  all: ['platform-connection'] as const,
  status: ['platform-connection', 'status'] as const,
};

const managedPackageQueryKeys = {
  all: ['managed-package'] as const,
  branding: ['managed-package', 'branding'] as const,
  status: ['managed-package', 'status'] as const,
};

function refreshPluginRuntimeState(
  queryClient: ReturnType<typeof useQueryClient>,
  slug: string,
) {
  queryClient.invalidateQueries({ queryKey: pluginQueryKeys.installed() });
  queryClient.invalidateQueries({ queryKey: marketQueryKeys.all });
  queryClient.invalidateQueries({ queryKey: pluginQueryKeys.config(slug) });
  queryClient.invalidateQueries({ queryKey: pluginQueryKeys.instances(slug) });
}

function refreshThemeRuntimeState(
  queryClient: ReturnType<typeof useQueryClient>,
  target: 'shop' | 'admin',
) {
  queryClient.invalidateQueries({ queryKey: themeQueryKeys.all });
  queryClient.invalidateQueries({ queryKey: themeQueryKeys.installed(target) });
  queryClient.invalidateQueries({ queryKey: themeQueryKeys.active(target) });
  queryClient.invalidateQueries({ queryKey: marketQueryKeys.all });
}

function refreshOfficialExtensionState(queryClient: ReturnType<typeof useQueryClient>) {
  queryClient.invalidateQueries({ queryKey: marketQueryKeys.all });
  queryClient.invalidateQueries({ queryKey: pluginQueryKeys.installed() });
  queryClient.invalidateQueries({ queryKey: themeQueryKeys.all });
  queryClient.invalidateQueries({ queryKey: managedPackageQueryKeys.all });
}

export function useManagedPackageBranding() {
  return useQuery({
    queryKey: managedPackageQueryKeys.branding,
    queryFn: async () => {
      const response = await managedPackageApi.getBranding();
      return unwrapApiResponse(response);
    },
    staleTime: 30 * 1000,
  });
}

export function useOfficialCatalog() {
  return useQuery({
    queryKey: marketQueryKeys.all,
    queryFn: async () => {
      const response = await marketApi.getOfficialCatalog();
      return unwrapApiResponse(response);
    },
    staleTime: 60 * 1000,
    // When the platform market is unreachable the catalog request fails slowly;
    // three default retries keep the skeleton cards up for minutes.
    retry: 1,
    retryDelay: 2 * 1000,
  });
}

export function useInstallOfficialExtension() {
  const queryClient = useQueryClient();
  const { getText, getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({
      slug,
      kind,
      version,
      activate,
    }: {
      slug: string;
      kind: 'plugin' | 'theme-shop' | 'theme-admin' | 'theme-app-shop' | 'theme-app-admin';
      version?: string;
      activate?: boolean;
    }) => {
      const response = await marketApi.installOfficialExtension(slug, { kind, version, activate });
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      refreshOfficialExtensionState(queryClient);
      toast.success(
        variables.kind === 'plugin'
          ? getText('merchant.plugins.installSuccess', 'Plugin installed successfully')
          : getText('merchant.themes.installSuccess', 'Theme installed successfully')
      );
    },
    onError: (error: unknown, variables) => {
      if (isAdminApiError(error)) {
        const isVersionConflict =
          error.code === 'VERSION_CONFLICT' || error.message.includes('is equal or newer');
        const isThemeActivationRace =
          variables.kind === 'theme-shop' &&
          error.code === 'NOT_FOUND' &&
          error.message.includes('not found for target');

        if (isVersionConflict || isThemeActivationRace) {
          refreshOfficialExtensionState(queryClient);
          toast.success(
            variables.kind === 'plugin'
              ? getText('merchant.plugins.installStateRefreshed', 'Plugin state refreshed')
              : getText('merchant.themes.installStateRefreshed', 'Theme state refreshed')
          );
          return;
        }
      }

      const fallbackKey = variables.kind === 'plugin'
        ? 'merchant.plugins.installFailed'
        : 'merchant.themes.installFailed';
      const fallbackText = variables.kind === 'plugin'
        ? 'Failed to install plugin'
        : 'Failed to install theme';

      if (isAdminApiError(error) && error.message.includes('Artifact download failed: 416')) {
        refreshOfficialExtensionState(queryClient);
        toast.error(
          getText(
            'merchant.extensions.installRetryRequired',
            'The previous partial download was invalid. Please retry the install.',
          ),
        );
        return;
      }
      toast.error(getErrorMessage(error, fallbackKey, fallbackText));
    },
  });
}

export function useManagedPackageStatus() {
  return useQuery({
    queryKey: managedPackageQueryKeys.status,
    queryFn: async () => {
      const response = await managedPackageApi.getStatus();
      return unwrapApiResponse(response);
    },
    staleTime: 30 * 1000,
  });
}

export function useActivateManagedPackage() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (activationCode: string) => {
      const response = await managedPackageApi.activate({ activationCode });
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: managedPackageQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: marketQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: themeQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: pluginQueryKeys.all });
      toast.success(getText('merchant.toast.commercialPackageActivated', 'Commercial package activated'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, 'merchant.extensions.managedPackageActivationFailed', 'Failed to activate commercial package'));
    },
  });
}

export function useProvisionManagedPackage() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async () => {
      const response = await managedPackageApi.provision();
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: managedPackageQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: marketQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: themeQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: pluginQueryKeys.all });
      toast.success(getText('merchant.toast.includedAssetsProvisionedSuccessfully', 'Included assets provisioned successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, 'merchant.extensions.managedPackageProvisionFailed', 'Failed to provision included assets'));
    },
  });
}

export function usePlatformConnectionStatus() {
  return useQuery({
    queryKey: platformConnectionQueryKeys.status,
    queryFn: async () => {
      const response = await platformConnectionApi.getStatus();
      return unwrapApiResponse(response);
    },
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchOnMount: 'always',
  });
}

export function useStartPlatformConnection() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (data: { instanceName?: string; originUrl?: string; coreVersion?: string }) => {
      const response = await platformConnectionApi.start(data);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: platformConnectionQueryKeys.all });
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, 'merchant.extensions.platformConnectFailed', 'Failed to start platform connection'));
    },
  });
}

export function usePollPlatformConnection() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (data: { deviceCode: string }) => {
      const response = await platformConnectionApi.poll(data);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: platformConnectionQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: marketQueryKeys.all });
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, 'merchant.extensions.platformPollFailed', 'Failed to refresh platform connection'));
    },
  });
}

export function useCompletePlatformConnection() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (data: { deviceCode: string; accountEmail: string; accountName?: string }) => {
      const response = await platformConnectionApi.complete(data);
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: platformConnectionQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: marketQueryKeys.all });
      toast.success(getText('merchant.toast.platformInstanceConnectedSuccessfully', 'Platform instance connected successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, 'merchant.extensions.platformCompleteFailed', 'Failed to complete platform connection'));
    },
  });
}

export function useBindPlatformTenant() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async () => {
      const response = await platformConnectionApi.bindTenant();
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: platformConnectionQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: marketQueryKeys.all });
      toast.success(getText('merchant.toast.defaultStoreBoundToTheOfficial', 'Default store bound to the official platform'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, 'merchant.extensions.platformBindTenantFailed', 'Failed to bind the default store'));
    },
  });
}

export function useDisconnectPlatformConnection() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async () => {
      const response = await platformConnectionApi.disconnect();
      return unwrapApiResponse(response);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: platformConnectionQueryKeys.all });
      queryClient.invalidateQueries({ queryKey: marketQueryKeys.all });
      toast.success(getText('merchant.toast.platformConnectionRemoved', 'Platform connection removed'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, 'merchant.extensions.platformDisconnectFailed', 'Failed to disconnect platform connection'));
    },
  });
}



// Get installed plugins
export function useInstalledPlugins() {
  return useQuery({
    queryKey: pluginQueryKeys.installed(),
    queryFn: async () => {
      const response = await pluginsApi.getInstalled();
      return unwrapApiResponse(response);
    },
    staleTime: 2 * 60 * 1000, // 2 minutes
  });
}

// Lightweight installed-plugin list for navigation (sidebar submenu). Unlike
// useInstalledPlugins this does not fan out per-plugin instance requests —
// the plain list endpoint already carries slug/name/enabled.
export interface InstalledPluginNavItem {
  slug: string;
  name: string;
  enabled: boolean;
}

export function useInstalledPluginNav() {
  return useQuery({
    queryKey: [...pluginQueryKeys.all, 'nav-installed'] as const,
    queryFn: async () => {
      const response = await apiClient.get('/extensions/plugin', { params: { page: 1, limit: 50 } });
      const unwrapped = unwrapApiResponse<{ items?: Array<Record<string, unknown>> }>(response);
      return (unwrapped.items || [])
        .map((item) => ({
          slug: String(item.slug || ''),
          name: String(item.displayName || item.name || item.slug || ''),
          enabled: item.enabled === 1 || item.enabled === true,
        }))
        .filter((item) => item.slug.length > 0)
        .sort((a, b) => {
          if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
          return a.name.localeCompare(b.name);
        });
    },
    staleTime: 2 * 60 * 1000,
    retry: false,
  });
}

// Get plugin configuration
export function usePluginConfig(slug: string) {
  return useQuery({
    queryKey: pluginQueryKeys.config(slug),
    queryFn: async () => {
      const response = await pluginsApi.getConfig(slug);
      return unwrapApiResponse(response);
    },
    enabled: !!slug,
  });
}

// Native affiliate adapter overview: partners, attributions, and commissions
// served by the Cloudflare-native core from native_affiliate_* tables. The
// generic plugin-detail endpoint is not implemented natively, so this query
// also acts as the capability probe for the dedicated affiliate workspace.
export interface AffiliateNativeOverviewData {
  totals?: {
    partnerCount?: number;
    organizationCount?: number;
    commissionCount?: number;
    commissionTotal?: number;
    commissionPending?: number;
    applicationPending?: number;
  };
  partners?: Array<Record<string, unknown>>;
  organizations?: Array<Record<string, unknown>>;
  commissions?: Array<Record<string, unknown>>;
  attributions?: Array<Record<string, unknown>>;
  applications?: AffiliateNativeApplication[];
}

/** A shopper's request, made on the storefront, to open an organization. The store decides. */
export interface AffiliateNativeApplication {
  id: string;
  organization_name: string;
  contact_name?: string | null;
  email: string;
  phone?: string | null;
  website?: string | null;
  message?: string | null;
  status: 'pending' | 'approved' | 'rejected';
  review_note?: string | null;
  reviewed_at?: string | null;
  organization_id?: string | null;
  created_at: string;
  username?: string | null;
}

/** What a partner's promo code applies to: every product, only the picked ones, or all but the picked ones. */
export type AffiliateScopeMode = 'all' | 'selected' | 'except';
export interface AffiliateScope {
  mode: AffiliateScopeMode;
  productIds: string[];
}

// Affiliate admin mutations — partner/organization rate + status edits and
// commission payout marks, all under the native admin overview contract.
export function useUpdateAffiliatePartner() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();
  return useMutation({
    mutationFn: async (input: { id: string; commissionRate?: number; status?: string; code?: string; discountRate?: number; discountType?: string; scope?: AffiliateScope }) => {
      const response = await apiClient.patch(`/extensions/plugin/affiliate/api/admin/partners/${input.id}`, {
        ...(input.commissionRate !== undefined ? { commissionRate: input.commissionRate } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(input.code !== undefined ? { code: input.code } : {}),
        ...(input.discountRate !== undefined ? { discountRate: input.discountRate } : {}),
        ...(input.discountType !== undefined ? { discountType: input.discountType } : {}),
        ...(input.scope ? { scope: { mode: input.scope.mode, productIds: input.scope.productIds } } : {}),
      });
      if (!response.success) throw new Error(getErrorMessage(response) || 'Update failed');
      return response.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...pluginQueryKeys.all, 'affiliate-native-overview', 'affiliate'] });
    },
  });
}

export function useUpdateAffiliateOrganization() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();
  return useMutation({
    mutationFn: async (input: { id: string; commissionRate?: number; status?: string }) => {
      const response = await apiClient.patch(`/extensions/plugin/affiliate/api/admin/organizations/${input.id}`, {
        ...(input.commissionRate !== undefined ? { commissionRate: input.commissionRate } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      });
      if (!response.success) throw new Error(getErrorMessage(response) || 'Update failed');
      return response.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...pluginQueryKeys.all, 'affiliate-native-overview', 'affiliate'] });
    },
  });
}

export function useUpdateAffiliateCommissionStatus() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();
  return useMutation({
    mutationFn: async (input: { id: string; status: 'pending' | 'paid' | 'reversed' }) => {
      const response = await apiClient.post(`/extensions/plugin/affiliate/api/admin/commissions/${input.id}/status`, { status: input.status });
      if (!response.success) throw new Error(getErrorMessage(response) || 'Update failed');
      return response.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...pluginQueryKeys.all, 'affiliate-native-overview', 'affiliate'] });
    },
  });
}

/** Opens an organization with the given account as its owner. */
export function useCreateAffiliateOrganization() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();
  return useMutation({
    mutationFn: async (input: { name: string; ownerUserId?: string; ownerEmail?: string; commissionRate?: number }) => {
      const response = await apiClient.post('/extensions/plugin/affiliate/api/admin/organizations', {
        name: input.name,
        ...(input.ownerUserId ? { ownerUserId: input.ownerUserId } : {}),
        ...(input.ownerEmail ? { ownerEmail: input.ownerEmail } : {}),
        ...(input.commissionRate !== undefined ? { commissionRate: input.commissionRate } : {}),
      });
      if (!response.success) throw new Error(getErrorMessage(response) || 'Could not create the organization');
      return response.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...pluginQueryKeys.all, 'affiliate-native-overview', 'affiliate'] });
    },
  });
}

/** Approves a storefront application (opening the organization with the applicant as owner) or declines it. */
export function useReviewAffiliateOrganizationApplication() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();
  return useMutation({
    mutationFn: async (input: { id: string; decision: 'approve' | 'reject'; commissionRate?: number; note?: string }) => {
      const response = await apiClient.post(`/extensions/plugin/affiliate/api/admin/applications/${input.id}/${input.decision}`, {
        ...(input.commissionRate !== undefined ? { commissionRate: input.commissionRate } : {}),
        ...(input.note ? { note: input.note } : {}),
      });
      if (!response.success) throw new Error(getErrorMessage(response) || 'Could not review the application');
      return response.data;
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: [...pluginQueryKeys.all, 'affiliate-native-overview', 'affiliate'] });
    },
  });
}

/** Every product of the catalog, for picking what a promo code applies to. Read page by page, a hundred at a time. */
export function useAffiliateScopeProducts() {
  return useQuery({
    queryKey: [...pluginQueryKeys.all, 'affiliate-scope-products'] as const,
    queryFn: async () => {
      const products: Array<{ id: string; name: string; price?: number | null; productKind?: string | null; requiresShipping?: boolean }> = [];
      for (let page = 1; page <= 50; page += 1) {
        const response = await productsApi.getAll(page, 100);
        if (!response.success) throw new Error('The product list could not be loaded');
        const data = unwrapApiResponse(response);
        const items = data.items || [];
        products.push(...items);
        if (items.length < 100 || page >= Number(data.totalPages || 1)) break;
      }
      return products;
    },
    staleTime: 5 * 60 * 1000,
  });
}

export function useAffiliateNativeOverview(slug: string) {
  return useQuery({
    queryKey: [...pluginQueryKeys.all, 'affiliate-native-overview', slug] as const,
    queryFn: async () => {
      const response = await apiClient.get('/extensions/plugin/affiliate/api/admin/overview');
      return unwrapApiResponse<AffiliateNativeOverviewData>(response);
    },
    enabled: slug === 'affiliate',
    retry: false,
    staleTime: 30_000,
  });
}



// Update plugin configuration mutation
export function useUpdatePluginConfig() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ slug, config }: {
      slug: string;
      config: Record<string, any>;
    }) => {
      const response = await pluginsApi.updateConfig(slug, config);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      refreshPluginRuntimeState(queryClient, variables.slug);
      toast.success(getText('merchant.toast.pluginConfigurationUpdatedSuccessfully', 'Plugin configuration updated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Toggle plugin enabled/disabled mutation
export function useTogglePlugin() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ slug, enabled }: {
      slug: string;
      enabled: boolean;
    }) => {
      const response = enabled
        ? await pluginsApi.enable(slug)
        : await pluginsApi.disable(slug);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      refreshPluginRuntimeState(queryClient, variables.slug);
      toast.success(`Plugin ${variables.enabled ? 'enabled' : 'disabled'} successfully`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Uninstall plugin mutation
export function useUninstallPlugin() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (slug: string) => {
      const response = await pluginsApi.uninstall(slug);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, slug) => {
      refreshPluginRuntimeState(queryClient, slug);
      toast.success(getText('merchant.toast.pluginUninstalledSuccessfully', 'Plugin uninstalled successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Restore plugin mutation (soft-uninstall rollback)
export function useRestorePlugin() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (slug: string) => {
      const response = await pluginsApi.restore(slug);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, slug) => {
      refreshPluginRuntimeState(queryClient, slug);
      toast.success(getText('merchant.toast.pluginRestoredSuccessfully', 'Plugin restored successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Purge plugin mutation (hard delete)
export function usePurgePlugin() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (slug: string) => {
      const response = await pluginsApi.purge(slug);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, slug) => {
      refreshPluginRuntimeState(queryClient, slug);
      toast.success(getText('merchant.toast.pluginPurgedPermanently', 'Plugin purged permanently'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// ==================== Plugin Instance Hooks (Multi-instance support) ====================

// Get plugin instances
export function usePluginInstances(slug: string) {
  return useQuery({
    queryKey: pluginQueryKeys.instances(slug),
    queryFn: async () => {
      const response = await pluginsApi.getInstances(slug);
      return unwrapApiResponse(response);
    },
    enabled: !!slug,
    staleTime: 60 * 1000, // 1 minute
  });
}

// Create plugin instance mutation
export function useCreatePluginInstance() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (variables: {
      slug: string;
      instanceKey: string;
      enabled?: boolean;
      config?: Record<string, unknown>;
      grantedPermissions?: string[];
      /** Caller-provided confirmation text, e.g. when the page-level Save creates the default instance. */
      successMessage?: string;
    }) => {
      const response = await pluginsApi.createInstance(variables.slug, {
        instanceKey: variables.instanceKey,
        enabled: variables.enabled,
        config: variables.config,
        grantedPermissions: variables.grantedPermissions,
      });
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      refreshPluginRuntimeState(queryClient, variables.slug);
      toast.success(variables.successMessage || `Instance "${variables.instanceKey}" created successfully`);
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Update plugin instance mutation
export function useUpdatePluginInstance() {
  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (variables: {
      slug: string;
      installationId: string;
      enabled?: boolean;
      config?: Record<string, unknown>;
      grantedPermissions?: string[];
      /** Caller-provided confirmation text; the page-level Save and the enable switch each name their own action. */
      successMessage?: string;
    }) => {
      const response = await pluginsApi.updateInstance(variables.slug, variables.installationId, {
        enabled: variables.enabled,
        config: variables.config,
        grantedPermissions: variables.grantedPermissions,
      });
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      refreshPluginRuntimeState(queryClient, variables.slug);
      toast.success(variables.successMessage || 'Instance updated successfully');
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// Delete plugin instance mutation
export function useDeletePluginInstance() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ slug, installationId }: { slug: string; installationId: string }) => {
      const response = await pluginsApi.deleteInstance(slug, installationId);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      refreshPluginRuntimeState(queryClient, variables.slug);
      toast.success(getText('merchant.toast.instanceDeletedSuccessfully', 'Instance deleted successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function usePluginInstanceTokenStatus(slug: string, installationId: string) {
  return useQuery({
    queryKey: pluginTokenQueryKeys.status(slug, installationId || 'default'),
    queryFn: async () => {
      const response = await pluginsApi.getInstanceTokenStatus(slug, installationId);
      return unwrapApiResponse(response);
    },
    enabled: Boolean(slug && installationId && installationId !== 'default'),
    staleTime: 30 * 1000,
  });
}

function invalidatePluginTokenStatus(queryClient: ReturnType<typeof useQueryClient>, slug: string, installationId: string) {
  queryClient.invalidateQueries({ queryKey: pluginTokenQueryKeys.status(slug, installationId) });
}

export function useIssuePluginInstanceToken() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ slug, installationId }: { slug: string; installationId: string }) => {
      const response = await pluginsApi.issueInstanceToken(slug, installationId);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      invalidatePluginTokenStatus(queryClient, variables.slug, variables.installationId);
      toast.success(getText('merchant.toast.gatewayAccessTokenIssued', 'Gateway access token issued'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useRefreshPluginInstanceToken() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ slug, installationId }: { slug: string; installationId: string }) => {
      const response = await pluginsApi.refreshInstanceToken(slug, installationId);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      invalidatePluginTokenStatus(queryClient, variables.slug, variables.installationId);
      toast.success(getText('merchant.toast.gatewayAccessTokenRotated', 'Gateway access token rotated'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useSuspendPluginInstanceToken() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ slug, installationId }: { slug: string; installationId: string }) => {
      const response = await pluginsApi.suspendInstanceToken(slug, installationId);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      invalidatePluginTokenStatus(queryClient, variables.slug, variables.installationId);
      toast.success(getText('merchant.toast.gatewayAccessTokenSuspended', 'Gateway access token suspended'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useResumePluginInstanceToken() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ slug, installationId }: { slug: string; installationId: string }) => {
      const response = await pluginsApi.resumeInstanceToken(slug, installationId);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      invalidatePluginTokenStatus(queryClient, variables.slug, variables.installationId);
      toast.success(getText('merchant.toast.gatewayAccessTokenResumed', 'Gateway access token resumed'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

export function useRevokePluginInstanceToken() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ slug, installationId }: { slug: string; installationId: string }) => {
      const response = await pluginsApi.revokeInstanceToken(slug, installationId);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      invalidatePluginTokenStatus(queryClient, variables.slug, variables.installationId);
      toast.success(getText('merchant.toast.gatewayAccessTokenRevoked', 'Gateway access token revoked'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error));
    },
  });
}

// --- Theme Management Hooks ---

const themeQueryKeys = {
  all: ['themes'] as const,
  installed: (target: string) => [...themeQueryKeys.all, 'installed', target] as const,
  active: (target: string) => [...themeQueryKeys.all, 'active', target] as const,
};

export function useThemes(target: 'shop' | 'admin' = 'shop'): UseQueryResult<PageResult<ThemeMeta>> {
  return useQuery({
    queryKey: themeQueryKeys.installed(target),
    queryFn: async () => {
      const response = await themesApi.getInstalled(target);
      return unwrapApiResponse(response);
    },
  });
}

export function useActiveTheme(target: 'shop' | 'admin' = 'shop'): UseQueryResult<ActiveTheme> {
  return useQuery({
    queryKey: themeQueryKeys.active(target),
    queryFn: async () => {
      const response = await themesApi.getActive(target);
      return unwrapApiResponse(response);
    },
  });
}

export function useActivateTheme() {
  const queryClient = useQueryClient();
  const { getText, getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ slug, target, type }: { slug: string; target: 'shop' | 'admin'; type?: 'pack' | 'app' }) => {
      const response = await themesApi.activate(slug, target, undefined, type);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, variables) => {
      refreshThemeRuntimeState(queryClient, variables.target);
      toast.success(getText('merchant.themes.activateSuccess', 'Theme activated successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, 'merchant.themes.activateFailed', 'Failed to activate theme'));
    },
  });
}

export function useRollbackTheme() {
  const queryClient = useQueryClient();
  const { getText, getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async (target: 'shop' | 'admin') => {
      const response = await themesApi.rollback(target);
      return unwrapApiResponse(response);
    },
    onSuccess: (_, target) => {
      refreshThemeRuntimeState(queryClient, target);
      toast.success(getText('merchant.themes.rollbackSuccess', 'Theme rolled back successfully'));
    },
    onError: (error: unknown) => {
      toast.error(getErrorMessage(error, 'merchant.themes.rollbackFailed', 'Failed to rollback theme'));
    },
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
