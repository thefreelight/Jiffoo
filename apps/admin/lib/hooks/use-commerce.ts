/**
 * Admin Commerce & Account React Query hooks — products, orders, customers,
 * categories, uploads, and account profile.
 */

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useT } from 'shared/src/i18n/react';
import {
  productsApi,
  ordersApi,
  usersApi,
  uploadApi,
  accountApi,
  authApi,
  cardConnectApi,
  esimAdminApi,
  isAdminApiError,
  unwrapApiResponse,
  type PaginationParams,
  type OrderStatsData,
  type UserStatsData,
  type ProductStatsData,
  type CustomerCard,
  type CustomerEsim,
} from '../api';
import type { ProductForm, Product, User, OrderKind } from '../types';
import { useAuthStore } from '../store';
import { queryKeys, useLocalizedApiFeedback } from './use-query-helpers';

// Products hooks
export function useProducts(params: PaginationParams = {}, coreFilter?: Pick<import('../api/core-products').CoreProductFilter, 'status' | 'categoryId'>) {
  return useQuery({
    queryKey: [...queryKeys.products, params, coreFilter],
    queryFn: async () => {
      const response = await productsApi.getAll(params.page, params.limit, params.search, params.productType, coreFilter);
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


// Orders hooks
export function useOrders(params: PaginationParams = {}) {
  return useQuery({
    queryKey: [...queryKeys.orders, params],
    queryFn: async () => {
      // The period is sent only when one was chosen; without it the core lists every order.
      const created = params.createdFrom && params.createdTo
        ? { createdFrom: params.createdFrom, createdTo: params.createdTo }
        : undefined;
      // So is a kind: without it the list holds every kind of order.
      const kind = params.kind === 'normal' || params.kind === 'gift' || params.kind === 'test' ? params.kind : undefined;
      // So is a group of statuses: without it the list holds every status of order.
      const statuses = params.statuses?.trim() || undefined;
      const response = await ordersApi.getAll(params.page, params.limit, params.status, params.search, created, kind, statuses);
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

// What an order is for the store's figures: a sale, a gift or a test. An administrator sets it;
// the core writes the change down, leaves the order as it is, takes it out of the sales figures
// and withdraws a commission of it that is still waiting to be paid.
export function useSetOrderKind() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback;
    const translated = t(key);
    return translated === key ? fallback : translated;
  };

  const queryClient = useQueryClient();
  const { getErrorMessage } = useLocalizedApiFeedback();

  return useMutation({
    mutationFn: async ({ id, data }: { id: string; data: { kind: OrderKind; note?: string } }) => {
      const response = await ordersApi.setKind(id, data);
      return unwrapApiResponse(response);
    },
    onSuccess: (_data, { data }) => {
      queryClient.invalidateQueries({ queryKey: queryKeys.orders });
      queryClient.invalidateQueries({ queryKey: queryKeys.adminDashboard });
      // What a customer has spent is read over the customer's sales alone.
      queryClient.invalidateQueries({ queryKey: queryKeys.users });
      queryClient.invalidateQueries({ queryKey: queryKeys.userStats });
      toast.success(data.kind === 'gift'
        ? getText('merchant.orders.kind.toastGift', '已标记为赠送')
        : data.kind === 'test'
          ? getText('merchant.orders.kind.toastTest', '已标记为测试订单')
          : getText('merchant.orders.kind.toastUnmark', '已取消标记'));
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

/** A customer's eSIMs and the quota of each. A store without the eSIM platform answers 404, read here as
 *  "nothing to show". Any other failure stays a failure, so the page says the quota could not be read
 *  instead of showing a customer without eSIMs. */
export function useCustomerEsims(userId: string) {
  return useQuery({
    queryKey: ['customers', userId, 'esims'] as const,
    queryFn: async () => {
      let items: CustomerEsim[];
      try {
        items = (unwrapApiResponse(await esimAdminApi.getCustomerEsims(userId)) as unknown as { items: CustomerEsim[] }).items;
      } catch (error) {
        if (isAdminApiError(error) && error.code === 'NOT_FOUND') return null;
        throw error;
      }
      return Array.isArray(items) ? items : [];
    },
    enabled: !!userId,
    retry: false,
    // The quota of an hour ago is not the quota now: read again whenever the block comes back into view.
    staleTime: 0,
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
