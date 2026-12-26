/**
 * Admin Commerce API — products, external sources, orders, customers, cards, and uploads.
 */

import type {
  AdminProductListItemDTO,
  AdminProductDetailDTO,
  AdminOrderListItemDTO,
  AdminOrderDetailDTO,
} from 'shared';
import type {
  ProductForm,
  OrderDetail,
  OrderKind,
  ShipFormOptions,
  CarrierDetectResult,
  CloudPrintOrderInput,
  CloudPrintOrderResult,
  OrderCloudPrintState,
  PickupPrintOrderInput,
  PickupPrintOrderResult,
  EsimFulfillment,
} from '../types';
import {
  apiClient,
  type ApiResponse,
  type PageResult,
  type PaginationParams,
  type UserProfile,
} from './client';

export interface ProductStatsData {
  metrics: {
    totalProducts: number;
    activeProducts: number;
    lowStockProducts: number;
    outOfStockProducts: number;
    totalProductsTrend: number;
    activeProductsTrend: number;
    lowStockProductsTrend: number;
    outOfStockProductsTrend: number;
  };
}

export interface OrderStatsData {
  metrics: {
    totalOrders: number;
    paidOrders: number;
    shippedOrders: number;
    refundedOrders: number;
    totalRevenue: number;
    currency: string;
    totalOrdersTrend: number;
    paidOrdersTrend: number;
    shippedOrdersTrend: number;
    refundedOrdersTrend: number;
    totalRevenueTrend: number;
    pendingOrders?: number;
    deliveredOrders?: number;
    pendingOrdersTrend?: number;
    deliveredOrdersTrend?: number;
  };
}

export interface UserStatsData {
  metrics: {
    totalUsers: number;
    activeUsers: number;
    inactiveUsers: number;
    newThisMonth: number;
    totalUsersTrend: number;
    activeUsersTrend: number;
    inactiveUsersTrend: number;
    newUsersTrend: number;
  };
}


export interface SourceChangeSummary {
  changedFields?: string[];
  [key: string]: unknown;
}

export interface ProductExternalSourceRecord {
  provider: string;
  installationId: string;
  storeId: string;
  externalProductCode: string;
  externalName: string | null;
  externalHash: string | null;
  sourceName: string | null;
  sourceDescription: string | null;
  sourceCategoryCode: string | null;
  sourceIsActive: boolean | null;
  sourcePayloadJson: Record<string, unknown> | null;
  sourcePayloadHash: string | null;
  syncStatus: string;
  sourceUpdatedAt: string | null;
  lastSyncedAt: string | null;
  lastComparedAt: string | null;
  lastApprovedAt: string | null;
  hasPendingChange: boolean;
  pendingChangeSummary: SourceChangeSummary | null;
}

export interface VariantExternalSourceRecord {
  coreVariantId: string;
  coreSkuCode: string | null;
  externalVariantCode: string;
  externalProductCode: string;
  externalHash: string | null;
  sourceVariantName: string | null;
  sourceSkuCode: string | null;
  sourceCostPrice: number | null;
  sourceIsActive: boolean | null;
  sourceAttributesJson: Record<string, unknown> | null;
  sourcePayloadHash: string | null;
  syncStatus: string;
  sourceUpdatedAt: string | null;
  lastSyncedAt: string | null;
  lastComparedAt: string | null;
  lastApprovedAt: string | null;
  hasPendingChange: boolean;
  pendingChangeSummary: SourceChangeSummary | null;
}

export interface ProductExternalSourceDetails {
  productId: string;
  productName: string;
  sourceProvider: string | null;
  linked: boolean;
  product: ProductExternalSourceRecord | null;
  variants: VariantExternalSourceRecord[];
}

export interface ProductSourceAckResult {
  productId: string;
  acknowledgedAt: string;
  productLinksUpdated: number;
  variantLinksUpdated: number;
}

export interface VariantSourceAckResult {
  productId: string;
  variantId: string;
  acknowledgedAt: string;
  variantLinksUpdated: number;
}

// Products API
export const productsApi = {
  getAll: (
    page = 1,
    limit = 10,
    search?: string,
    productType?: string,
    filter?: Pick<import('./core-products').CoreProductFilter, 'status' | 'categoryId'>
  ): Promise<ApiResponse<PageResult<AdminProductListItemDTO>>> =>
    apiClient.get('/admin/products', { params: { page, limit, search, productType, ...filter } }),

  getStats: (params?: {
    search?: string;
    categoryId?: string;
    lowStockThreshold?: number;
  }): Promise<ApiResponse<ProductStatsData>> =>
    apiClient.get('/admin/products/stats', { params }),

  getById: (id: string): Promise<ApiResponse<AdminProductDetailDTO>> => apiClient.get(`/admin/products/${id}`),

  getExternalSource: (id: string): Promise<ApiResponse<ProductExternalSourceDetails>> => apiClient.get(`/admin/products/${id}/external-source`),

  acknowledgeSourceChanges: (id: string): Promise<ApiResponse<ProductSourceAckResult>> => apiClient.post(`/admin/products/${id}/ack-source-change`),

  acknowledgeVariantSourceChange: (id: string, variantId: string): Promise<ApiResponse<VariantSourceAckResult>> =>
    apiClient.post(`/admin/products/${id}/variants/${variantId}/ack-source-change`),

  create: (data: ProductForm): Promise<ApiResponse<AdminProductDetailDTO>> => apiClient.post('/admin/products', data),

  update: (id: string, data: Partial<ProductForm>): Promise<ApiResponse<AdminProductDetailDTO>> => apiClient.put(`/admin/products/${id}`, data),

  // Native instances: storefront copy is admin-owned. Each saves one field into
  // the copy override store and leaves the other as it is; an empty string resets
  // that field to the synced (Odoo) copy.
  updateDescription: (id: string, description: string): Promise<ApiResponse<AdminProductDetailDTO>> =>
    apiClient.put(`/admin/products/${id}/description`, { description }),

  updateName: (id: string, name: string): Promise<ApiResponse<AdminProductDetailDTO>> =>
    apiClient.put(`/admin/products/${id}/name`, { name }),

  delete: (id: string): Promise<ApiResponse<void>> => apiClient.delete(`/admin/products/${id}`),

  getCategories: (page = 1, limit = 20): Promise<ApiResponse<PageResult<any>>> =>
    apiClient.get('/admin/products/categories', { params: { page, limit } }),
};

// Orders API
export const ordersApi = {
  getAll: (
    page = 1,
    limit = 10,
    status?: string,
    search?: string,
    created?: { createdFrom?: string; createdTo?: string },
    kind?: OrderKind,
    statuses?: string,
  ): Promise<ApiResponse<PageResult<AdminOrderListItemDTO>>> =>
    apiClient.get('/admin/orders', { params: { page, limit, status, search, ...created, kind, statuses } }),

  getStats: (): Promise<ApiResponse<OrderStatsData>> =>
    apiClient.get('/admin/orders/stats'),

  getById: (id: string): Promise<ApiResponse<AdminOrderDetailDTO>> => apiClient.get(`/admin/orders/${id}`),

  updateItemFulfillment: (
    id: string,
    itemId: string,
    data: { fulfillmentStatus?: string; fulfillmentData?: Record<string, unknown> | null }
  ): Promise<ApiResponse<AdminOrderDetailDTO>> =>
    apiClient.put(`/admin/orders/${id}/items/${itemId}/fulfillment`, data),

  updateStatus: (id: string, status: string): Promise<ApiResponse<OrderDetail>> =>
    apiClient.put(`/admin/orders/${id}/status`, { status }),

  shipOrder: (id: string, data: {
    carrier: string;
    trackingNumber: string;
    items?: Array<{ orderItemId: string; quantity: number }>
  }): Promise<ApiResponse<OrderDetail>> =>
    apiClient.post(`/admin/orders/${id}/ship`, data),

  // Re-drive automated BOSS provisioning on a paid eSIM order (idempotent).
  redeliverEsim: (id: string): Promise<ApiResponse<{ triggered: boolean; placed: number; skipped: boolean; esimFulfillment: EsimFulfillment }>> =>
    apiClient.post(`/admin/orders/${id}/esim/redeliver`),

  // Manual fulfilment by an administrator — paid or not. A BOSS eSIM order is
  // ordered upstream (note only); physical goods take a carrier shipment.
  fulfillOrder: (id: string, data: {
    note?: string;
    carrier?: string;
    carrierCode?: string;
    trackingNumber?: string;
    trackingUrl?: string;
    scope?: 'domestic' | 'international';
  }): Promise<ApiResponse<OrderDetail>> =>
    apiClient.post(`/admin/orders/${id}/fulfill`, data),

  cancelOrder: (id: string, cancelReason: string): Promise<ApiResponse<OrderDetail>> =>
    apiClient.post(`/admin/orders/${id}/cancel`, { cancelReason }),

  // What the order is for the store's figures: a sale, a gift or a test. An
  // administrator sets it; the core writes the change down and answers with
  // the order as it now reads.
  setKind: (id: string, data: { kind: OrderKind; note?: string }): Promise<ApiResponse<OrderDetail>> =>
    apiClient.put(`/admin/orders/${id}/kind`, data),

  refundOrder: (id: string, data: { reason?: string; idempotencyKey: string }): Promise<ApiResponse<OrderDetail>> =>
    apiClient.post(`/admin/orders/${id}/refund`, data),
};

// Ship dialog carrier picker, provided by the official shipping plugin.
// When the plugin is absent or disabled these calls 404 and the ship
// dialog silently falls back to its free-text form.
export const shipFormApi = {
  getShipForm: (): Promise<ApiResponse<ShipFormOptions>> =>
    apiClient.get('/extensions/plugin/shipping/api/admin/ship-form'),

  detectCarrier: (trackingNumber: string): Promise<ApiResponse<CarrierDetectResult>> =>
    apiClient.post('/extensions/plugin/shipping/api/admin/carriers/detect', { trackingNumber }),

  cloudPrintOrder: (orderId: string, data: CloudPrintOrderInput): Promise<ApiResponse<CloudPrintOrderResult>> =>
    apiClient.post(`/extensions/plugin/shipping/api/admin/orders/${encodeURIComponent(orderId)}/cloud-print`, data),

  pickupPrintOrder: (orderId: string, data: PickupPrintOrderInput & { pickupStartTime?: string; pickupEndTime?: string }): Promise<ApiResponse<PickupPrintOrderResult>> =>
    apiClient.post(`/extensions/plugin/shipping/api/admin/orders/${encodeURIComponent(orderId)}/pickup-print`, data),

  manualPickupPrint: (data: PickupPrintOrderInput & { reference?: string; platform?: 'yunyang' | 'kuaidi100'; channelId?: string; pickupStartTime?: string; pickupEndTime?: string }): Promise<ApiResponse<PickupPrintOrderResult>> =>
    apiClient.post('/extensions/plugin/shipping/api/admin/pickup-print', data),

  queryPickupQuotes: (data: {
    recAddr: string;
    sendAddr?: string;
    weight?: number;
    carriers?: string[];
    platform?: 'yunyang' | 'kuaidi100';
    recName?: string;
    recMobile?: string;
    sendName?: string;
    sendMobile?: string;
  }): Promise<ApiResponse<{
    quotes: Array<{
      carrierCode: string;
      kuaidicom: string;
      carrierName: string;
      available: boolean;
      price: number | null;
      originalPrice?: number | null;
      firstPrice: number | null;
      overPrice: number | null;
      serviceType: string | null;
      channelId?: string | null;
      channelName?: string | null;
      platform?: 'yunyang' | 'kuaidi100';
      error: string | null;
    }>;
    platform?: 'yunyang' | 'kuaidi100';
    sendAddr: string;
    recAddr: string;
    weight: string;
  }>> =>
    apiClient.post('/extensions/plugin/shipping/api/admin/pickup-quotes', data),

  listShipments: (): Promise<ApiResponse<{
    items: Array<{
      id: string;
      providerKey?: string;
      orderId: string;
      source: 'manual' | 'order';
      operation: string;
      merchantReference: string;
      state: string;
      logisticsStage?: string;
      logisticsStageLabel?: string;
      latestEventText?: string | null;
      latestEventTime?: string | null;
      trackingEvents?: Array<{ time: string; context: string; location?: string }>;
      canCancel?: boolean;
      taskId: string | null;
      trackingNumber: string | null;
      bulkpen: string | null;
      carrierCode: string;
      carrierName: string;
      recipientName: string;
      recipientMobile: string;
      recipientAddress: string;
      cargo: string;
      remark: string;
      payMode: 'online' | 'offline';
      createdAt: string;
      updatedAt: string;
      pickupLabel: import('@/lib/types').PickupLabelData | null;
    }>;
    labelWidthMm: number;
    labelHeightMm: number;
    kuaimaiDeviceSn: string | null;
    pickupPayMode: 'online' | 'offline';
    yunyangEnabled?: boolean;
  }>> =>
    apiClient.get('/extensions/plugin/shipping/api/admin/shipments'),

  cancelShipment: (id: string, cancelMsg?: string): Promise<ApiResponse<{
    id: string;
    state: string;
    logisticsStage: string;
    logisticsStageLabel: string;
    alreadyCancelled?: boolean;
  }>> =>
    apiClient.post(`/extensions/plugin/shipping/api/admin/shipments/${encodeURIComponent(id)}/cancel`, {
      ...(cancelMsg ? { cancelMsg } : {}),
    }),

  trackShipment: (id: string): Promise<ApiResponse<{
    id: string;
    trackingNumber: string;
    logisticsStage: string;
    logisticsStageLabel: string;
    latestEventText: string | null;
    latestEventTime: string | null;
    events: Array<{ time: string; context: string; location?: string }>;
  }>> =>
    apiClient.post(`/extensions/plugin/shipping/api/admin/shipments/${encodeURIComponent(id)}/track`, {}),

  reprintPickupLabel: (data: { sn?: string; pickupLabel: import('@/lib/types').PickupLabelData }): Promise<ApiResponse<Record<string, unknown>>> =>
    apiClient.post('/extensions/plugin/shipping/api/admin/providers/kuaimai/print-pickup-label', data),

  getOrderCloudPrint: (orderId: string): Promise<ApiResponse<OrderCloudPrintState>> =>
    apiClient.get(`/extensions/plugin/shipping/api/admin/orders/${encodeURIComponent(orderId)}/cloud-print`),

  reprintLabel: (data: { taskId: string; siid?: string }): Promise<ApiResponse<Record<string, unknown>>> =>
    apiClient.post('/extensions/plugin/shipping/api/admin/providers/kuaidi100/reprint', data),

  printKuaiMaiImages: (data: { imagesBase64: string[]; sn?: string; widthMm?: number; heightMm?: number; printTimes?: number }): Promise<ApiResponse<Record<string, unknown>>> =>
    apiClient.post('/extensions/plugin/shipping/api/admin/providers/kuaimai/print-images', data),

  bindKuaiMaiDevice: (data?: { sn?: string; deviceKey?: string; bindName?: string }): Promise<ApiResponse<Record<string, unknown>>> =>
    apiClient.post('/extensions/plugin/shipping/api/admin/providers/kuaimai/bind', data ?? {}),

  getKuaiMaiStatus: (data?: { sn?: string; sns?: string[] }): Promise<ApiResponse<Record<string, unknown>>> =>
    apiClient.post('/extensions/plugin/shipping/api/admin/providers/kuaimai/status', data ?? {}),
};

// An order line that put a plan on an ICCID: a new eSIM, or a plan added to one.
export interface CustomerCardOrder {
  orderId: string;
  orderNumber: string;
  productId: string | null;
  productName: string;
  quantity: number;
  createdAt: string | null;
  status: string | null;
  paymentStatus: string | null;
  kind: 'new' | 'top-up';
}

export interface CustomerCardProfile {
  iccid: string;
  enabled: boolean;
  name: string;
  provider: string;
  source: string | null;
  syncedAt: string;
  orders: CustomerCardOrder[];
}

// A card bound to a customer's account, the plans on it as the app last read
// it, and the orders that bought those plans.
export interface CustomerCard {
  id: string;
  cardId: string;
  eid: string | null;
  status: string;
  verificationStatus: string;
  boundAt: string | null;
  verifiedAt: string | null;
  lastSeenAt: string | null;
  sku: string | null;
  batch: string | null;
  profiles: CustomerCardProfile[];
}

// A customer's cards, provided by the official card-connect plugin.
// When the plugin is absent or disabled the call 404s and the customer page
// shows no cards block.
export const cardConnectApi = {
  getCustomerCards: (userId: string): Promise<ApiResponse<{ items: CustomerCard[] }>> =>
    apiClient.get(`/extensions/plugin/bokmoo-connect/api/admin/customers/${userId}/cards`),
};

/** Whether an eSIM is in service, as the eSIM platform reports it. */
export type EsimQuotaState = 'NOT_ACTIVATED' | 'ACTIVE' | 'EXHAUSTED' | 'EXPIRED';

// An eSIM of a customer as the eSIM platform holds it: the plan in use on it
// and the quota of every plan on it together. A figure may be spelled out
// instead of given as a number, so both are accepted.
export interface CustomerEsim {
  iccid: string;
  status?: string | null;
  label?: string | null;
  currentPackage?: string | null;
  sourceOrderNo?: string | null;
  quotaTotalMb?: number | string | null;
  quotaUsedMb?: number | string | null;
  /** When the plan in use runs out; null before the eSIM's first use. */
  quotaExpiresAt?: string | null;
  quotaState?: EsimQuotaState | string | null;
}

// A customer's eSIMs and the quota of each, read by the core out of the eSIM
// platform. A store without the platform answers 404 and the customer page
// shows no block for it.
export const esimAdminApi = {
  getCustomerEsims: (userId: string): Promise<ApiResponse<{ items: CustomerEsim[] }>> =>
    apiClient.get(`/admin/users/${userId}/esims`),
};

// Users API
export const usersApi = {
  getAll: (params: PaginationParams = {}): Promise<ApiResponse<PageResult<UserProfile>>> => {
    const { page = 1, limit = 10, search } = params;
    return apiClient.get('/admin/users', { params: { page, limit, search } });
  },

  getStats: (): Promise<ApiResponse<UserStatsData>> =>
    apiClient.get('/admin/users/stats'),

  getById: (id: string): Promise<ApiResponse<UserProfile>> => apiClient.get(`/admin/users/${id}`),

  create: (data: {
    email: string;
    password: string;
    username?: string;
    role?: string;
  }): Promise<ApiResponse<UserProfile>> => apiClient.post('/admin/users', data),

  update: (id: string, data: {
    username?: string;
    role?: string;
    avatar?: string;
    isActive?: boolean;
  }): Promise<ApiResponse<UserProfile>> => apiClient.put(`/admin/users/${id}`, data),

  // `force` deletes the account together with its orders and other records.
  delete: (id: string, options: { force?: boolean } = {}): Promise<ApiResponse<void>> =>
    apiClient.delete(`/admin/users/${id}`, { params: options.force ? { force: true } : undefined }),

  resetPassword: (id: string, newPassword: string): Promise<ApiResponse<{ message: string }>> =>
    apiClient.post(`/admin/users/${id}/reset-password`, { newPassword }),
};


// Upload API
export const uploadApi = {
  uploadProductImage: (file: File): Promise<ApiResponse<{ url: string }>> => {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient.post('/admin/products/upload-image', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  uploadAvatar: (file: File): Promise<ApiResponse<{ url: string }>> => {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient.post('/account/avatar', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },
};
