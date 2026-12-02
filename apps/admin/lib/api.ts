/**
 * Admin API Client
 * Uses unified AuthClient. 
 */

import {
  createAdminClient,
  getAdminClient,
  type ApiResponse,
  type CommercialPackageProjection,
  type ManagedPackageBrandingResponse,
  type ManagedPackageStatusResponse,
  type ListResult,
  type PageResult,
  type UserProfile,
  // Import DTO types
  type AdminProductListItemDTO,
  type AdminProductDetailDTO,
  type AdminOrderListItemDTO,
  type AdminOrderDetailDTO,
} from 'shared';
import type {
  OfficialCatalogSolutionOffer,
  OfficialCatalogSolutionPackageMeta,
} from 'shared/src/extensions/official-catalog';
import type { AuthBootstrapStatus } from 'shared/src/types/auth';
import type {
  PlatformConnectionPollRequest,
  PlatformConnectionStartRequest,
  PlatformConnectionStatus,
} from 'shared';

export type { ApiResponse, ListResult, PageResult, UserProfile };

import type {
  ProductForm,
  Product,
  Order,
  OrderDetail,
  ThemeMeta,
  ActiveTheme,
  PluginMetaWithState,
  PluginConfigMeta,
  PluginState,
  HealthMetricsResponse,
  HealthSummaryResponse,
  ShipFormOptions,
  CarrierDetectResult,
  EsimFulfillment,
} from './types';

/**
 * Unwrap ApiResponse and throw error if success is false
 * This is the SINGLE SOURCE OF TRUTH for unwrapping in Admin.
 */
export class AdminApiError extends Error {
  code: string;
  details?: unknown;

  constructor(message: string, code: string = 'ERROR', details?: unknown) {
    super(message);
    this.name = 'AdminApiError';
    this.code = code;
    this.details = details;
  }
}

export function isAdminApiError(error: unknown): error is AdminApiError {
  return error instanceof AdminApiError;
}

export function unwrapApiResponse<T>(response: ApiResponse<T>): T {
  if (response.success) {
    return response.data as T;
  }

  const error = response.error;
  let message = 'Request failed';
  let code = 'ERROR';
  let details: unknown = undefined;

  if (typeof error === 'object' && error !== null) {
    message = (error as { message?: string }).message || message;
    code = (error as { code?: string }).code || code;
    details = (error as { details?: unknown }).details;
  } else if (typeof error === 'string') {
    message = error;
  } else if (response.message) {
    message = response.message;
  }

  throw new AdminApiError(message, code, details);
}

export interface DashboardData {
  metrics: {
    totalRevenue: number;
    totalOrders: number;
    totalProducts: number;
    totalUsers: number;
    currency: string;
    totalRevenueTrend: number;
    totalOrdersTrend: number;
    totalProductsTrend: number;
    totalUsersTrend: number;
  };
  ordersByStatus: Record<string, number>;
  recentOrders: Order[];
  /** The days the figures were read over, and the same number of days before them. */
  range?: { from: string; to: string; days: number; kind: number | 'custom' }
  /** The period against the one before it (thirty days by default). Cloudflare Native reports it; absent elsewhere. */
  period?: {
    days: number;
    /** The currency most paid revenue came in. */
    currency: string;
    revenue: { current: number; previous: number };
    orders: { current: number; previous: number };
    newCustomers: { current: number; previous: number };
  };
  /** Paid orders per UTC day, oldest first: a year, and the year before it to compare with. */
  series?: Array<{ day: string; revenue: number; orders: number }>;
  /** Best sellers of the last thirty days by units, with the thirty days before. */
  topProducts?: Array<{ productId: string; name: string; sold: number; previousSold: number }>;
}

export interface ThemeTargetsResponse {
  targets: Array<'shop' | 'admin'>;
}

export type SystemSettingsMap = Record<string, unknown>;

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

export interface InventoryStatsData {
  /** Forecast figures: the self-hosted core reports them, Cloudflare Native has no forecasts. */
  metrics?: {
    totalAlerts: number;
    stockoutRisks: number;
    overstockItems: number;
    avgAccuracy: number;
    totalAlertsTrend: number;
    stockoutRisksTrend: number;
    overstockItemsTrend: number;
    avgAccuracyTrend: number;
  };
  /** What the catalog holds: units, what they are worth, and the products at or below the low-stock threshold. Cloudflare Native reports it. */
  stock?: {
    products: number;
    units: number;
    value: number;
    lowStockProducts: number;
    outOfStockProducts: number;
    lowStockThreshold: number;
  };
}

export interface InventoryDashboardData {
  alerts: {
    items: Array<{
      id: string;
      productId: string;
      productName?: string;
      variantId: string;
      variantName?: string | null;
      alertType: 'STOCKOUT_RISK' | 'OVERSTOCK' | 'REORDER_POINT';
      severity: 'HIGH' | 'MEDIUM' | 'LOW';
      status: 'ACTIVE' | 'DISMISSED' | 'RESOLVED';
      message: string;
      threshold: number | null;
      currentStock: number;
      recommendedOrder: number | null;
      resolvedAt: string | null;
      createdAt: string;
      updatedAt: string;
    }>;
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  context: {
    productId: string | null;
    variantId: string | null;
  };
  accuracy: {
    avgAccuracy: number;
    avgMAPE: number;
    avgMAE: number;
    avgRMSE: number;
    totalForecasts: number;
    accuracyTrend: 'IMPROVING' | 'DECLINING' | 'STABLE';
    period: {
      startDate: string;
      endDate: string;
    };
  } | null;
  latestForecast: {
    id: string;
    productId: string;
    variantId: string;
    forecastDate: string;
    predictedDemand: number;
    confidence: number;
    method: 'MOVING_AVERAGE' | 'LINEAR_REGRESSION' | 'SEASONAL_DECOMPOSITION';
    seasonalFactors: {
      weeklyPattern: number[];
      monthlyPattern: number[];
      dayOfWeekMultipliers: Record<string, number>;
      holidayImpact: Record<string, number> | null;
    } | null;
    trendAnalysis: {
      dailyAverage: number;
      weeklyAverage: number;
      monthlyAverage: number;
      growthRate: number;
      trend: 'INCREASING' | 'DECREASING' | 'STABLE';
      volatility: number;
      confidence: number;
    };
    reorderPoint: {
      reorderPoint: number;
      safetyStock: number;
      averageDailyDemand: number;
      leadTime: number;
      maxDailyDemand: number;
      daysUntilStockout: number | null;
      recommendedOrderQuantity: number;
    };
    createdAt: string;
    updatedAt: string;
  } | null;
}

// Type definitions (Admin specific)
export interface PaginationParams {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  role?: string;
  productType?: string;
}

export interface AccountProfile {
  id: string;
  email: string;
  username: string;
  avatar: string | null;
  createdAt: string;
  updatedAt: string;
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

// Lazy initialize API client
let _apiClient: ReturnType<typeof createAdminClient> | null = null;

const getApiClient = () => {
  if (!_apiClient) {
    _apiClient = createAdminClient({
      storageType: 'hybrid',
      customConfig: {
        // Theme App ZIP installs can take longer than typical API calls (upload + unzip + validation)
        timeout: 120000,
      }
    });
  }
  return _apiClient;
};

// Export Proxy
export const apiClient = new Proxy({} as ReturnType<typeof createAdminClient>, {
  get: (target, prop) => {
    return getApiClient()[prop as keyof ReturnType<typeof createAdminClient>];
  }
});

export { getAdminClient };

// Auth API
export const authApi = {
  forgotPassword: (email: string): Promise<ApiResponse<void>> =>
    apiClient.forgotPassword(email),

  resetPassword: (data: { email: string; code: string; password: string }): Promise<ApiResponse<void>> =>
    apiClient.resetPassword(data),

  login: async (identifier: string, password: string) => {
    const response = await apiClient.post<{
      access_token: string;
      token_type: string;
      expires_in: number;
      refresh_token?: string;
    }>('/admin/auth/login', { identifier, password }, { withCredentials: true });
    if (response.success && response.data?.access_token) {
      apiClient.setToken(response.data.access_token);
      if (response.data.refresh_token) {
        (apiClient as unknown as { setRefreshToken: (token: string) => void })
          .setRefreshToken(response.data.refresh_token);
      }
    }
    return response;
  },

  getLoginConfig: (): Promise<ApiResponse<{
    demoModeEnabled: boolean;
    demoCredentials: {
      email: string;
      password: string;
    } | null;
  }>> =>
    apiClient.get('/auth/login-config'),

  me: (): Promise<ApiResponse<UserProfile>> => apiClient.get('/admin/auth/me'),

  bootstrapStatus: (): Promise<ApiResponse<AuthBootstrapStatus>> =>
    apiClient.get('/auth/bootstrap-status'),

  logout: async () => {
    try {
      return await apiClient.post<void>('/admin/auth/logout', {}, { withCredentials: true });
    } finally {
      apiClient.clearAuth();
    }
  },

  refreshToken: () => apiClient.post('/admin/auth/refresh', {
    refresh_token: apiClient.getRefreshToken(),
  }, { withCredentials: true }),

  changePassword: (currentPassword: string, newPassword: string): Promise<ApiResponse<{ passwordChanged: boolean; changedAt: string }>> =>
    apiClient.post('/admin/auth/change-password', { currentPassword, newPassword }),
};

export const accountApi = {
  getProfile: (): Promise<ApiResponse<AccountProfile>> =>
    apiClient.get('/account/profile'),

  updateProfile: (data: { username?: string; avatar?: string }): Promise<ApiResponse<AccountProfile>> =>
    apiClient.put('/account/profile', data),

  updateEmail: (newEmail: string, currentPassword: string): Promise<ApiResponse<AccountProfile>> =>
    apiClient.put('/account/email', { newEmail, currentPassword }),
};

// Products API
export const productsApi = {
  getAll: (
    page = 1,
    limit = 10,
    search?: string,
    productType?: string
  ): Promise<ApiResponse<PageResult<AdminProductListItemDTO>>> =>
    apiClient.get('/admin/products', { params: { page, limit, search, productType } }),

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
  getAll: (page = 1, limit = 10, status?: string, search?: string): Promise<ApiResponse<PageResult<AdminOrderListItemDTO>>> =>
    apiClient.get('/admin/orders', { params: { page, limit, status, search } }),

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

// Dashboard API
/** The days the dashboard is read over: one of the chart's tabs, or two dates (UTC days, both inclusive). */
export type DashboardRangeQuery = { kind: 'tab'; days: 7 | 30 | 90 | 365 } | { kind: 'custom'; from: string; to: string }

export const dashboardApi = {
  get: (range?: DashboardRangeQuery): Promise<ApiResponse<DashboardData>> =>
    apiClient.get('/admin/dashboard', {
      params: range?.kind === 'custom' ? { from: range.from, to: range.to } : range ? { days: range.days } : undefined,
    }),
};

// Health Monitoring API
export const healthApi = {
  getMetrics: (): Promise<ApiResponse<HealthMetricsResponse>> =>
    apiClient.get('/admin/health/metrics'),

  getSummary: (): Promise<ApiResponse<HealthSummaryResponse>> =>
    apiClient.get('/admin/health/summary'),
};

// Plugin Instance types
export interface PluginInstance {
  installationId: string;
  pluginSlug: string;
  instanceKey: string;
  enabled: boolean;
  config: Record<string, unknown>;
  configMeta?: PluginConfigMeta;
  grantedPermissions: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateInstanceRequest {
  instanceKey: string;
  enabled?: boolean;
  config?: Record<string, unknown>;
  grantedPermissions?: string[];
}

export interface UpdateInstanceRequest {
  enabled?: boolean;
  config?: Record<string, unknown>;
  grantedPermissions?: string[];
}

export interface PluginServiceTokenStatus {
  installationId: string;
  pluginSlug: string;
  status: 'active' | 'suspended' | 'revoked';
  issuedAt: string;
  expiresAt: string;
  lastUsedAt?: string | null;
}

export type OfficialCatalogInstallState = 'not_installed' | 'installed' | 'enabled' | 'active';
export type OfficialCatalogReleaseStatus = 'published' | 'catalog-only' | 'offline';
export type OfficialCatalogPricingModel = 'free' | 'one_time' | 'subscription' | 'member';

export interface OfficialCatalogItem {
  slug: string;
  name: string;
  kind: 'theme' | 'plugin';
  listingDomain?: 'app_marketplace' | 'goods_marketplace' | 'merchant_store';
  listingKind?: 'theme' | 'plugin';
  providerType?: 'platform' | 'developer' | 'vendor' | 'merchant';
  version: string;
  author: string;
  description: string;
  category: string;
  deliveryMode: 'package-managed' | 'service-managed';
  paymentMode?: 'platform_collect' | 'merchant_collect';
  settlementTargetType?: 'platform' | 'developer' | 'vendor' | 'merchant' | 'none';
  settlementTargetId?: string | null;
  target?: 'shop' | 'admin';
  pricingModel: OfficialCatalogPricingModel;
  /** A membership item whose basic features everyone may use: it installs without a membership. */
  freeBase?: boolean;
  price: number;
  currency: string;
  installState: OfficialCatalogInstallState;
  releaseStatus: OfficialCatalogReleaseStatus;
  source: 'builtin' | 'installed' | 'local-zip' | 'official-market' | 'catalog';
  availableInMarket: boolean;
  marketError?: string;
  rating?: number;
  downloads?: number;
  thumbnailUrl?: string;
  compatibility?: string;
  screenshots?: string[];
  installedVersion?: string | null;
  sellableVersion?: string;
  latestVersion?: string | null;
  artifactPackageUrl?: string | null;
  updateAvailable?: boolean;
  configRequired?: boolean;
  configReady?: boolean;
  missingConfigFields?: string[];
  solutionOffer?: OfficialCatalogSolutionOffer | null;
  solutionPackage?: OfficialCatalogSolutionPackageMeta | null;
}

export interface OfficialCatalogResponse {
  items: OfficialCatalogItem[];
  marketOnline: boolean;
  marketError?: string;
  officialMarketOnly: boolean;
  managedPackage?: CommercialPackageProjection | null;
  generatedAt: string;
}

export interface InstallOfficialExtensionRequest {
  version?: string;
  activate?: boolean;
  kind: 'plugin' | 'theme-shop' | 'theme-admin' | 'theme-app-shop' | 'theme-app-admin';
}

export interface InstallOfficialExtensionResult {
  kind: string;
  slug: string;
  version: string;
  source: string;
  fsPath?: string;
}

export interface ActivateManagedPackageRequest {
  activationCode: string;
}

export type {
  PlatformConnectionStatus,
};

const DEFAULT_PLUGIN_INSTANCE_KEY = 'default';

type PluginConfigReadiness = {
  configRequired: boolean;
  configReady: boolean;
  missingConfigFields: string[];
};

function isObject(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function evaluateConfigReadiness(
  configSchema: Record<string, any> | undefined,
  config: Record<string, any> | undefined,
  configMeta?: PluginConfigMeta
): PluginConfigReadiness {
  if (!configSchema || Object.keys(configSchema).length === 0) {
    return {
      configRequired: false,
      configReady: true,
      missingConfigFields: [],
    };
  }

  const currentConfig = isObject(config) ? config : {};
  const missingConfigFields: string[] = [];
  let configRequired = false;

  for (const [key, descriptor] of Object.entries(configSchema)) {
    if (!isObject(descriptor) || !descriptor.required) {
      continue;
    }
    configRequired = true;
    const value = currentConfig[key];
    const type = typeof descriptor.type === 'string' ? descriptor.type : '';
    const secretConfigured = Boolean(configMeta?.secretFields?.[key]?.configured);

    if (value === undefined || value === null) {
      if (type === 'secret' && secretConfigured) {
        continue;
      }
      missingConfigFields.push(key);
      continue;
    }

    if (type === 'string' && (typeof value !== 'string' || value.trim().length === 0)) {
      missingConfigFields.push(key);
      continue;
    }

    if (type === 'secret' && ((typeof value !== 'string' || value.trim().length === 0) && !secretConfigured)) {
      missingConfigFields.push(key);
      continue;
    }

    if (type === 'object') {
      if (!isObject(value) || Object.keys(value).length === 0) {
        missingConfigFields.push(key);
      }
      continue;
    }

    if (type === 'array' && (!Array.isArray(value) || value.length === 0)) {
      missingConfigFields.push(key);
      continue;
    }
  }

  return {
    configRequired,
    configReady: !configRequired || missingConfigFields.length === 0,
    missingConfigFields,
  };
}

function parseManifestJson(value: any): Record<string, any> | null {
  if (!value) return null;
  if (typeof value === 'object') {
    return value as Record<string, any>;
  }
  if (typeof value !== 'string') return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function toPluginState(slug: string, detail: any, instance: PluginInstance | null): PluginState {
  const parsedManifest = parseManifestJson(detail?.manifestJson);

  const configSchema = (parsedManifest?.configSchema || detail?.configSchema || undefined) as Record<string, any> | undefined;
  const config = (instance?.config || {}) as Record<string, any>;
  const readiness = evaluateConfigReadiness(configSchema, config, instance?.configMeta);

  return {
    slug,
    enabled: instance?.enabled ?? false,
    config,
    configMeta: instance?.configMeta,
    adminUi: parsedManifest?.adminUi || detail?.adminUi || undefined,
    configSchema,
    configRequired: readiness.configRequired,
    configReady: readiness.configReady,
    missingConfigFields: readiness.missingConfigFields,
    name: detail?.name,
    version: detail?.version,
    description: detail?.description,
    author: detail?.author,
    category: detail?.category,
    runtimeType: detail?.runtimeType,
    source: detail?.source || 'installed',
  } as PluginState;
}

async function fetchPluginDetail(slug: string): Promise<any> {
  const response = await apiClient.get(`/extensions/plugin/${slug}`) as ApiResponse<any>;
  if (!response.success) {
    const message = response.error?.message || `Plugin "${slug}" not found`;
    const code = response.error?.code || 'NOT_FOUND';
    throw new AdminApiError(message, code, response.error?.details);
  }
  return response.data || {};
}

async function fetchPluginInstances(slug: string): Promise<PluginInstance[]> {
  const response = await apiClient.get(`/extensions/plugin/${slug}/instances`, {
    params: { page: 1, limit: 100 },
  }) as ApiResponse<PageResult<PluginInstance>>;
  if (!response.success || !response.data) return [];
  return response.data.items || [];
}

async function getDefaultInstance(slug: string): Promise<PluginInstance | null> {
  const instances = await fetchPluginInstances(slug);
  return instances.find((item) => item.instanceKey === DEFAULT_PLUGIN_INSTANCE_KEY) || instances[0] || null;
}

function toApiErrorPayload(
  error: unknown,
  fallbackCode: string,
  fallbackMessage: string
): { code: string; message: string; details?: unknown } {
  if (isAdminApiError(error)) {
    return {
      code: error.code || fallbackCode,
      message: error.message || fallbackMessage,
      details: error.details,
    };
  }
  if (error instanceof Error) {
    return {
      code: fallbackCode,
      message: error.message || fallbackMessage,
    };
  }
  return {
    code: fallbackCode,
    message: fallbackMessage,
  };
}

export const marketApi = {
  getOfficialCatalog: (): Promise<ApiResponse<OfficialCatalogResponse>> =>
    apiClient.get('/admin/market/official-catalog'),

  getHealth: (): Promise<ApiResponse<{
    officialMarketOnly: boolean;
    signatureMode: string;
    officialKeyPresent: boolean;
    marketApiUrl: string;
    marketOnline: boolean;
    marketLatencyMs: number;
    marketStatus?: number;
    marketError?: string;
  }>> =>
    apiClient.get('/admin/market/health'),

  installOfficialExtension: (
    slug: string,
    data: InstallOfficialExtensionRequest
  ): Promise<ApiResponse<InstallOfficialExtensionResult>> =>
    apiClient.post(`/admin/market/extensions/${slug}/install`, data, {
      timeout: 120000,
    }),
};

export const managedPackageApi = {
  getBranding: (): Promise<ApiResponse<ManagedPackageBrandingResponse>> =>
    apiClient.get('/admin/commercial-package/branding'),

  getStatus: (): Promise<ApiResponse<ManagedPackageStatusResponse>> =>
    apiClient.get('/admin/commercial-package/status'),

  activate: (data: ActivateManagedPackageRequest): Promise<ApiResponse<ManagedPackageStatusResponse>> =>
    apiClient.post('/admin/commercial-package/activate', data),

  provision: (): Promise<ApiResponse<ManagedPackageStatusResponse>> =>
    apiClient.post('/admin/commercial-package/provision', {}, { timeout: 120000 }),
};

export const platformConnectionApi = {
  getStatus: (): Promise<ApiResponse<PlatformConnectionStatus>> =>
    apiClient.get('/admin/platform/connection/status'),

  start: (data: Omit<PlatformConnectionStartRequest, 'instanceKey'>): Promise<ApiResponse<PlatformConnectionStatus>> =>
    apiClient.post('/admin/platform/connection/start', data),

  poll: (data: PlatformConnectionPollRequest): Promise<ApiResponse<PlatformConnectionStatus>> =>
    apiClient.post('/admin/platform/connection/poll', data),

  complete: (data: { deviceCode: string; accountEmail: string; accountName?: string }): Promise<ApiResponse<PlatformConnectionStatus>> =>
    apiClient.post('/admin/platform/connection/complete', data),

  bindTenant: (): Promise<ApiResponse<PlatformConnectionStatus>> =>
    apiClient.post('/admin/platform/connection/bind-tenant', {}),

  disconnect: (): Promise<ApiResponse<PlatformConnectionStatus>> =>
    apiClient.post('/admin/platform/connection/disconnect', {}),
};

// Plugin Management API
export const pluginsApi = {
  getInstalled: async (page = 1, limit = 20): Promise<ApiResponse<PageResult<PluginMetaWithState>>> => {
    const response = await apiClient.get('/extensions/plugin', { params: { page, limit } }) as ApiResponse<PageResult<any>>;
    if (!response.success || !response.data) {
      return response as ApiResponse<PageResult<PluginMetaWithState>>;
    }

    const items = await Promise.all(
      (response.data.items || []).map(async (plugin: any) => {
        const defaultInstance = await getDefaultInstance(plugin.slug).catch(() => null);
        const parsedManifest = parseManifestJson(plugin?.manifestJson);
        const configSchema = (parsedManifest?.configSchema || plugin?.configSchema || undefined) as Record<string, any> | undefined;
        const config = (defaultInstance?.config || {}) as Record<string, any>;
        const readiness = evaluateConfigReadiness(configSchema, config, defaultInstance?.configMeta);

        return {
          ...plugin,
          source: (plugin?.source || 'installed') as PluginMetaWithState['source'],
          enabled: plugin?.deletedAt ? false : (defaultInstance?.enabled ?? false),
          deletedAt: plugin?.deletedAt || null,
          uninstalled: Boolean(plugin?.deletedAt),
          configRequired: readiness.configRequired,
          configReady: readiness.configReady,
          missingConfigFields: readiness.missingConfigFields,
        } as PluginMetaWithState;
      })
    );

    return {
      ...response,
      data: {
        ...response.data,
        items,
      },
    } as ApiResponse<PageResult<PluginMetaWithState>>;
  },

  getConfig: async (slug: string): Promise<ApiResponse<PluginState>> => {
    try {
      const [detail, instance] = await Promise.all([
        fetchPluginDetail(slug),
        getDefaultInstance(slug),
      ]);

      return {
        success: true,
        data: toPluginState(slug, detail, instance),
      };
    } catch (error: any) {
      return {
        success: false,
        error: {
          code: 'NOT_FOUND',
          message: error?.message || `Plugin "${slug}" not found`,
        },
      };
    }
  },

  updateConfig: async (slug: string, config: Record<string, any>): Promise<ApiResponse<PluginState>> => {
    try {
      const detail = await fetchPluginDetail(slug);
      const existing = await getDefaultInstance(slug);

      if (existing) {
        const response = await apiClient.patch(`/extensions/plugin/${slug}/instances/${existing.installationId}`, {
          config,
          enabled: existing.enabled,
        });
        unwrapApiResponse(response);
      } else {
        const response = await apiClient.post(`/extensions/plugin/${slug}/instances`, {
          instanceKey: DEFAULT_PLUGIN_INSTANCE_KEY,
          enabled: true,
          config,
        });
        unwrapApiResponse(response);
      }

      const latest = await getDefaultInstance(slug);
      return {
        success: true,
        data: toPluginState(slug, detail, latest),
      };
    } catch (error: any) {
      const normalized = toApiErrorPayload(error, 'UPDATE_ERROR', 'Failed to update plugin config');
      return {
        success: false,
        error: normalized,
      };
    }
  },

  enable: async (slug: string): Promise<ApiResponse<PluginState>> => {
    try {
      const detail = await fetchPluginDetail(slug);
      const existing = await getDefaultInstance(slug);

      if (existing) {
        const response = await apiClient.patch(`/extensions/plugin/${slug}/instances/${existing.installationId}`, {
          enabled: true,
          config: existing.config,
        });
        unwrapApiResponse(response);
      } else {
        const response = await apiClient.post(`/extensions/plugin/${slug}/instances`, {
          instanceKey: DEFAULT_PLUGIN_INSTANCE_KEY,
          enabled: true,
          config: {},
        });
        unwrapApiResponse(response);
      }

      const latest = await getDefaultInstance(slug);
      return {
        success: true,
        data: toPluginState(slug, detail, latest),
      };
    } catch (error: any) {
      const normalized = toApiErrorPayload(error, 'UPDATE_ERROR', 'Failed to enable plugin');
      return {
        success: false,
        error: normalized,
      };
    }
  },

  disable: async (slug: string): Promise<ApiResponse<PluginState>> => {
    try {
      const detail = await fetchPluginDetail(slug);
      const existing = await getDefaultInstance(slug);

      if (existing) {
        const response = await apiClient.patch(`/extensions/plugin/${slug}/instances/${existing.installationId}`, {
          enabled: false,
          config: existing.config,
        });
        unwrapApiResponse(response);
      }

      const latest = await getDefaultInstance(slug);
      return {
        success: true,
        data: toPluginState(slug, detail, latest ? { ...latest, enabled: false } : null),
      };
    } catch (error: any) {
      const normalized = toApiErrorPayload(error, 'UPDATE_ERROR', 'Failed to disable plugin');
      return {
        success: false,
        error: normalized,
      };
    }
  },

  installFromZip: (file: File): Promise<ApiResponse<{ slug: string; version: string }>> => {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient.post('/extensions/plugin/install', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  installBundleFromZip: (file: File): Promise<ApiResponse<any>> => {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient.post('/extensions/bundle/install', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  uninstall: (slug: string): Promise<ApiResponse<{ kind: 'plugin'; slug: string; uninstalled: boolean }>> =>
    apiClient.delete(`/extensions/plugin/${slug}`),

  restore: (slug: string): Promise<ApiResponse<{ kind: 'plugin'; slug: string; restored: boolean }>> =>
    apiClient.post(`/extensions/plugin/${slug}/restore`),

  purge: (slug: string): Promise<ApiResponse<{ kind: 'plugin'; slug: string; purged: boolean }>> =>
    apiClient.delete(`/extensions/plugin/${slug}/purge`),

  // ============================================================================
  // Instance Management API (Multi-instance support)
  // ============================================================================

  /** Get all instances for a plugin */
  getInstances: (slug: string, page = 1, limit = 20): Promise<ApiResponse<PageResult<PluginInstance>>> =>
    apiClient.get(`/extensions/plugin/${slug}/instances`, { params: { page, limit } }),

  /** Create a new instance for a plugin */
  createInstance: (
    slug: string,
    data: CreateInstanceRequest
  ): Promise<ApiResponse<PluginInstance>> =>
    apiClient.post(`/extensions/plugin/${slug}/instances`, data),

  /** Update an instance */
  updateInstance: (
    slug: string,
    installationId: string,
    data: UpdateInstanceRequest
  ): Promise<ApiResponse<PluginInstance>> =>
    apiClient.patch(`/extensions/plugin/${slug}/instances/${installationId}`, data),

  /** Delete (soft-delete) an instance */
  deleteInstance: (slug: string, installationId: string): Promise<ApiResponse<{
    pluginSlug: string;
    installationId: string;
    instanceKey: string;
    deleted: boolean;
  }>> =>
    apiClient.delete(`/extensions/plugin/${slug}/instances/${installationId}`),

  /** Get latest service token status for an instance */
  getInstanceTokenStatus: (slug: string, installationId: string): Promise<ApiResponse<PluginServiceTokenStatus | null>> =>
    apiClient.get(`/extensions/plugin/${slug}/instances/${installationId}/token/status`),

  /** Issue a new service token for an instance */
  issueInstanceToken: (slug: string, installationId: string): Promise<ApiResponse<{
    token: string;
    installationId: string;
    pluginSlug: string;
  }>> =>
    apiClient.post(`/extensions/plugin/${slug}/instances/${installationId}/token`),

  /** Refresh an existing service token for an instance */
  refreshInstanceToken: (slug: string, installationId: string): Promise<ApiResponse<{
    token: string;
    installationId: string;
    pluginSlug: string;
  }>> =>
    apiClient.post(`/extensions/plugin/${slug}/instances/${installationId}/token/refresh`),

  /** Suspend the active service token for an instance */
  suspendInstanceToken: (slug: string, installationId: string): Promise<ApiResponse<{
    installationId: string;
    pluginSlug: string;
    suspended: boolean;
  }>> =>
    apiClient.post(`/extensions/plugin/${slug}/instances/${installationId}/token/suspend`),

  /** Resume the suspended service token for an instance */
  resumeInstanceToken: (slug: string, installationId: string): Promise<ApiResponse<{
    installationId: string;
    pluginSlug: string;
    resumed: boolean;
  }>> =>
    apiClient.post(`/extensions/plugin/${slug}/instances/${installationId}/token/resume`),

  /** Revoke the latest service token for an instance */
  revokeInstanceToken: (slug: string, installationId: string): Promise<ApiResponse<{
    installationId: string;
    pluginSlug: string;
    revoked: boolean;
  }>> =>
    apiClient.delete(`/extensions/plugin/${slug}/instances/${installationId}/token`),
};

// Themes Management API
export const themesApi = {
  getTargets: (): Promise<ApiResponse<ThemeTargetsResponse>> =>
    apiClient.get('/admin/themes'),

  getInstalled: (
    target: 'shop' | 'admin' = 'shop',
    page = 1,
    limit = 20
  ): Promise<ApiResponse<PageResult<ThemeMeta>>> =>
    apiClient.get(`/admin/themes/${target}/installed`, { params: { page, limit } }),

  getActive: (target: 'shop' | 'admin' = 'shop'): Promise<ApiResponse<ActiveTheme>> =>
    apiClient.get(`/admin/themes/${target}/active`),

  activate: (
    slug: string,
    target: 'shop' | 'admin' = 'shop',
    config?: Record<string, unknown>,
    type?: 'pack' | 'app'
  ): Promise<ApiResponse<ActiveTheme>> => {
    const body: Record<string, unknown> = {};
    if (config) body.config = config;
    if (type) body.type = type;
    return apiClient.post(`/admin/themes/${target}/${slug}/activate`, body);
  },

  rollback: (target: 'shop' | 'admin' = 'shop'): Promise<ApiResponse<ActiveTheme>> =>
    apiClient.post(`/admin/themes/${target}/rollback`, {}),

  updateConfig: (config: any, target: 'shop' | 'admin' = 'shop'): Promise<ApiResponse<ActiveTheme>> =>
    apiClient.put(`/admin/themes/${target}/config`, config),

  installFromZip: (target: 'shop' | 'admin', file: File): Promise<ApiResponse<{ slug: string; version: string }>> => {
    const formData = new FormData();
    formData.append('file', file);
    const kind = `theme-${target}`;
    return apiClient.post(`/extensions/${kind}/install`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  installThemeAppFromZip: (target: 'shop' | 'admin', file: File): Promise<ApiResponse<{ slug: string; version: string }>> => {
    const formData = new FormData();
    formData.append('file', file);
    const kind = `theme-app-${target}`;
    return apiClient.post(`/extensions/${kind}/install`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  uninstall: (target: 'shop' | 'admin', slug: string, type: 'pack' | 'app' = 'pack'): Promise<ApiResponse<void>> => {
    const kind = type === 'app' ? `theme-app-${target}` : `theme-${target}`;
    return apiClient.delete(`/extensions/${kind}/${slug}`);
  },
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

// Upgrade API
export const upgradeApi = {
  getVersion: (): Promise<ApiResponse<{
    currentVersion: string;
    latestVersion: string;
    updateAvailable: boolean;
    releaseNotes?: string | null;
    changelogUrl?: string | null;
    sourceArchiveUrl?: string | null;
    checksumUrl?: string | null;
    releaseTag?: string | null;
    repository?: string | null;
    deliveryMode?: 'image-first' | 'source-archive' | null;
    runtimeImages?: {
      api: string;
      admin: string;
      shop: string;
      updater: string;
    } | null;
    releaseDate?: string | null;
    releaseChannel: 'stable' | 'prerelease';
    deploymentMode: 'single-host' | 'docker-compose' | 'k8s' | 'unsupported';
    deploymentModeSource: 'env' | 'k8s-signals' | 'compose-signals' | 'single-host-signals' | 'fallback';
    deploymentModeReason?: string | null;
    oneClickUpgradeSupported: boolean;
    oneClickUpgradeAvailable?: boolean;
    oneClickUpgradeBlockedReason?: string | null;
    updateSource: 'env-manifest' | 'default-public-manifest' | 'local-fallback';
    manifestUrl?: string | null;
    manifestStatus: 'available' | 'missing' | 'unreachable' | 'invalid';
    manifestError?: string | null;
    minimumAutoUpgradableVersion?: string | null;
    requiresManualIntervention?: boolean;
    recoveryMode: 'automatic-recovery';
    manualGuidance?: string | null;
  }>> =>
    apiClient.get('/upgrade/version'),

  getStatus: (): Promise<ApiResponse<{
    status: string;
    progress: number;
    currentStep?: string | null;
    error?: string | null;
    targetVersion?: string | null;
    updatedAt?: string | null;
  }>> =>
    apiClient.get('/upgrade/status'),

  resetStatus: (): Promise<ApiResponse<{
    status: string;
    progress: number;
    currentStep?: string | null;
    error?: string | null;
    targetVersion?: string | null;
    updatedAt?: string | null;
  }>> =>
    apiClient.post('/upgrade/status/reset', {}),

  perform: (targetVersion: string): Promise<ApiResponse<{
    targetVersion: string;
    started: boolean;
    completed: boolean;
    completedAt?: string | null;
  }>> =>
    apiClient.post('/upgrade/perform', { targetVersion }),

  check: (targetVersion: string): Promise<ApiResponse<{
    compatible: boolean;
    currentVersion: string;
    targetVersion: string;
    issues: string[];
    warnings: string[];
  }>> => apiClient.post('/upgrade/check', { targetVersion }),

  backup: (): Promise<ApiResponse<{ id: string; version: string; createdAt: string; size: number }>> =>
    apiClient.post('/upgrade/backup', {}),
};

// Settings API
export const settingsApi = {
  getAll: (): Promise<ApiResponse<SystemSettingsMap>> =>
    apiClient.get('/admin/settings'),

  batchUpdate: (settings: SystemSettingsMap): Promise<ApiResponse<SystemSettingsMap>> =>
    apiClient.put('/admin/settings/batch', { settings }),
};

// Inventory Forecasting API
export const inventoryApi = {
  getDashboard: (params: {
    page?: number;
    limit?: number;
    status?: 'ACTIVE' | 'DISMISSED' | 'RESOLVED';
    productId?: string;
    variantId?: string;
  }): Promise<ApiResponse<InventoryDashboardData>> =>
    apiClient.get('/admin/inventory/dashboard', { params }),

  getStats: (): Promise<ApiResponse<InventoryStatsData>> =>
    apiClient.get('/admin/inventory/stats'),

  generateForecast: (data: {
    productId: string;
    variantId: string;
    days?: number;
    historicalDays?: number;
  }): Promise<ApiResponse<any>> => apiClient.post('/admin/inventory/forecast', data),
  recomputeAll: (data?: {
    days?: number;
    historicalDays?: number;
  }): Promise<ApiResponse<any>> => apiClient.post('/admin/inventory/recompute-all', data || {}),
  checkAndCreateAlerts: (productId: string, variantId: string): Promise<ApiResponse<any>> =>
    apiClient.post('/admin/inventory/alerts/check', { productId, variantId }),

  dismissAlert: (id: string, reason?: string): Promise<ApiResponse<any>> =>
    apiClient.put(`/admin/inventory/alerts/${id}/dismiss`, { reason }),

  resolveAlert: (id: string): Promise<ApiResponse<any>> =>
    apiClient.put(`/admin/inventory/alerts/${id}/resolve`),

  updateAlertStatus: (id: string, status: 'ACTIVE' | 'DISMISSED' | 'RESOLVED', reason?: string): Promise<ApiResponse<any>> =>
    apiClient.put(`/admin/inventory/alerts/${id}/status`, { status, reason }),

  recordAccuracy: (forecastId: string, actualDemand: number): Promise<ApiResponse<any>> =>
    apiClient.post(`/admin/inventory/accuracy/${forecastId}`, { actualDemand }),
};

// SEO Redirect types
export interface SeoRedirect {
  id: string;
  fromPath: string;
  toPath: string;
  statusCode: number;
  isActive: boolean;
  hitCount: number;
}

// Promotions/Discounts API
export interface Promotion {
  id: string;
  code: string;
  type: 'PERCENTAGE' | 'FIXED_AMOUNT' | 'BUY_X_GET_Y' | 'FREE_SHIPPING';
  value: number;
  description?: string;
  minAmount?: number;
  maxUses?: number;
  usedCount: number;
  startDate?: string;
  endDate?: string;
  isActive: boolean;
  stackable: boolean;
  createdAt: string;
  updatedAt: string;
}

// SEO Redirect API
export const redirectsApi = {
  getAll: (page = 1, limit = 10, search?: string): Promise<ApiResponse<PageResult<SeoRedirect>>> =>
    apiClient.get('/seo/redirects', { params: { page, limit, search } }),

  getById: (id: string): Promise<ApiResponse<SeoRedirect>> =>
    apiClient.get(`/seo/redirects/${id}`),

  create: (data: { fromPath: string; toPath: string; statusCode?: number; isActive?: boolean }): Promise<ApiResponse<SeoRedirect>> =>
    apiClient.post('/seo/redirects', data),

  update: (id: string, data: Partial<SeoRedirect>): Promise<ApiResponse<SeoRedirect>> =>
    apiClient.put(`/seo/redirects/${id}`, data),

  delete: (id: string): Promise<ApiResponse<void>> =>
    apiClient.delete(`/seo/redirects/${id}`),
};

// SEO Audit types
export interface SeoIssue {
  id: string;
  type: string;
  severity: 'critical' | 'warning' | 'info';
  message: string;
  entity: {
    type: 'product' | 'category';
    id: string;
    name: string;
    slug: string;
  };
  recommendation?: string;
}

export interface AuditSummary {
  totalIssues: number;
  critical: number;
  warnings: number;
  info: number;
  issuesByType: Record<string, number>;
}

export interface AuditResult {
  summary: AuditSummary;
  issues: SeoIssue[];
  timestamp: string;
}

export interface AuditStats {
  products: {
    total: number;
    missingMetaTitle: number;
    missingMetaDescription: number;
    missingCanonicalUrl: number;
    missingStructuredData: number;
  };
  categories: {
    total: number;
    missingMetaTitle: number;
    missingMetaDescription: number;
    missingCanonicalUrl: number;
    missingStructuredData: number;
  };
}

// SEO Audit API
export const seoAuditApi = {
  runAudit: (options?: {
    includeProducts?: boolean;
    includeCategories?: boolean;
    limit?: number;
    offset?: number;
  }): Promise<ApiResponse<AuditResult>> =>
    apiClient.get('/seo/audit', { params: options }),

  getStats: (): Promise<ApiResponse<AuditStats>> =>
    apiClient.get('/seo/audit/stats'),
};

export interface PromotionForm {
  code: string;
  type: 'PERCENTAGE' | 'FIXED_AMOUNT' | 'BUY_X_GET_Y' | 'FREE_SHIPPING';
  value: number;
  description?: string;
  minAmount?: number;
  maxUses?: number;
  startDate?: string;
  endDate?: string;
  isActive?: boolean;
  stackable?: boolean;
  productIds?: string[];
  customerGroups?: string[];
}

export const promotionsApi = {
  getAll: (page = 1, limit = 10, search?: string, type?: string): Promise<ApiResponse<PageResult<Promotion>>> =>
    apiClient.get('/admin/discounts', { params: { page, limit, search, type } }),

  getById: (id: string): Promise<ApiResponse<Promotion>> =>
    apiClient.get(`/admin/discounts/${id}`),

  create: (data: PromotionForm): Promise<ApiResponse<Promotion>> =>
    apiClient.post('/admin/discounts', data),

  update: (id: string, data: Partial<PromotionForm>): Promise<ApiResponse<Promotion>> =>
    apiClient.put(`/admin/discounts/${id}`, data),

  delete: (id: string): Promise<ApiResponse<void>> =>
    apiClient.delete(`/admin/discounts/${id}`),
};

// Errors API
export const errorsApi = {
  getAll: (params: {
    page?: number;
    limit?: number;
    search?: string;
    severity?: string;
    resolved?: boolean;
    startDate?: string;
    endDate?: string;
    sortBy?: string;
    sortOrder?: string;
  } = {}): Promise<ApiResponse<PageResult<any>>> => {
    const { page = 1, limit = 10, ...filters } = params;
    return apiClient.get('/admin/errors', { params: { page, limit, ...filters } });
  },

  getById: (id: string): Promise<ApiResponse<any>> =>
    apiClient.get(`/admin/errors/${id}`),

  resolve: (id: string): Promise<ApiResponse<any>> =>
    apiClient.patch(`/admin/errors/${id}/resolve`, { resolved: true }),

  unresolve: (id: string): Promise<ApiResponse<any>> =>
    apiClient.patch(`/admin/errors/${id}/resolve`, { resolved: false }),

  getStats: (): Promise<ApiResponse<any>> =>
    apiClient.get('/admin/errors/stats'),

  getTrends: (timeRange?: string): Promise<ApiResponse<any>> =>
    apiClient.get('/admin/errors/trends', { params: { timeRange } }),
};

// Tool Discovery (automated trending-AI-tool intake + admin review)
export interface ToolDiscoveryItem {
  id: string;
  source: string;
  source_id: string;
  name: string;
  tagline: string | null;
  description: string | null;
  url: string | null;
  domain: string | null;
  metrics_json: string;
  keywords_json: string;
  status: 'pending' | 'approved' | 'rejected' | 'duplicate';
  product_id: string | null;
  review_note: string | null;
  reviewed_at: string | null;
  discovered_at: string;
  created_at: string;
  updated_at: string;
}

export interface ToolDiscoveryApprovePayload {
  name?: string;
  description?: string;
  websiteUrl?: string;
  categoryName?: string;
  tags?: string[];
  rating?: number;
  featured?: boolean;
}

export const toolDiscoveriesApi = {
  list: (params: { page?: number; limit?: number; status?: string; source?: string } = {}): Promise<ApiResponse<PageResult<ToolDiscoveryItem>>> =>
    apiClient.get('/api/admin/tool-discoveries', { params }),

  run: (): Promise<ApiResponse<{ sources: Array<{ source: string; inserted?: number; skipped?: string }>; totalInserted: number }>> =>
    apiClient.post('/api/admin/tool-discoveries/run'),

  approve: (id: string, data: ToolDiscoveryApprovePayload = {}): Promise<ApiResponse<{ productId: string; catalogTotal: number }>> =>
    apiClient.post(`/api/admin/tool-discoveries/${encodeURIComponent(id)}/approve`, data),

  reject: (id: string, note?: string): Promise<ApiResponse<{ id: string; status: string }>> =>
    apiClient.post(`/api/admin/tool-discoveries/${encodeURIComponent(id)}/reject`, { note }),
};

// ============================================================
// Staff Management (Admin RBAC)
// ============================================================

export interface StaffMembership {
  membershipId: string;
  userId: string;
  email: string;
  username: string;
  avatar?: string | null;
  accountRole: string;
  accountActive: boolean;
  emailVerified: boolean;
  adminRole: string;
  status: 'ACTIVE' | 'SUSPENDED';
  isOwner: boolean;
  extraPermissions: string[];
  revokedPermissions: string[];
  effectivePermissions: string[];
  createdAt: string;
  updatedAt: string;
  membershipCreatedByUserId?: string | null;
  membershipUpdatedByUserId?: string | null;
  accountCreatedAt: string;
  accountUpdatedAt: string;
}

export interface StaffRoleDefinition {
  role: string;
  label: string;
  permissions: string[];
}

export interface StaffPermissionCatalogGroup {
  group: string;
  label: string;
  permissions: Array<{
    key: string;
    label: string;
    description: string;
  }>;
}

export interface StaffAuditLogEntry {
  id: string;
  staffUserId: string;
  staffEmail: string;
  staffUsername?: string | null;
  actorUserId?: string | null;
  actorEmail?: string | null;
  actorUsername?: string | null;
  action: string;
  metadata?: Record<string, unknown> | null;
  createdAt: string;
}

export interface StaffMutationPayload {
  role: string;
  status?: 'ACTIVE' | 'SUSPENDED';
  isOwner?: boolean;
  extraPermissions?: string[];
  revokedPermissions?: string[];
}

export interface StaffCreatePayload extends StaffMutationPayload {
  email: string;
  username: string;
  password?: string;
}

export const staffApi = {
  getAll: (params: {
    page?: number;
    limit?: number;
    search?: string;
    role?: string;
    status?: string;
  } = {}): Promise<ApiResponse<PageResult<StaffMembership>>> => {
    const { page = 1, limit = 20, ...filters } = params;
    return apiClient.get('/admin/staff', { params: { page, limit, ...filters } });
  },

  getRoles: (): Promise<ApiResponse<StaffRoleDefinition[]>> =>
    apiClient.get('/admin/staff/roles'),

  getPermissions: (): Promise<ApiResponse<StaffPermissionCatalogGroup[]>> =>
    apiClient.get('/admin/staff/permissions'),

  getByUserId: (userId: string): Promise<ApiResponse<StaffMembership>> =>
    apiClient.get(`/admin/staff/${userId}`),

  getAuditLogs: (userId: string, page = 1, limit = 20): Promise<ApiResponse<PageResult<StaffAuditLogEntry>>> =>
    apiClient.get(`/admin/staff/${userId}/audit`, { params: { page, limit } }),

  create: (data: StaffCreatePayload): Promise<ApiResponse<StaffMembership>> =>
    apiClient.post('/admin/staff', data),

  update: (userId: string, data: StaffMutationPayload): Promise<ApiResponse<StaffMembership>> =>
    apiClient.patch(`/admin/staff/${userId}`, data),

  remove: (userId: string): Promise<ApiResponse<void>> =>
    apiClient.delete(`/admin/staff/${userId}`),

  resendInvite: (userId: string): Promise<ApiResponse<{ success: boolean }>> =>
    apiClient.post(`/admin/staff/${userId}/invite`, {}),
};

export default apiClient;

// ============================================
// Redemption codes (native coupon plugin)
// ============================================

export interface RedemptionCodeDTO {
  id: string;
  code: string;
  productId: string;
  variantId: string | null;
  quantity: number;
  active: number | boolean;
  expiresAt: string | null;
  createdAt: string;
  claimedByUserId: string | null;
  claimedAt: string | null;
  orderId: string | null;
}

export interface CreateRedemptionCodeInput {
  code?: string;
  productId: string;
  variantId?: string;
  quantity?: number;
  expiresAt?: string;
}

export const redemptionsApi = {
  list: (): Promise<ApiResponse<{ items: RedemptionCodeDTO[]; total: number }>> =>
    apiClient.get('/plugins/coupon/admin/product-redemption-codes'),

  create: (input: CreateRedemptionCodeInput): Promise<ApiResponse<RedemptionCodeDTO>> =>
    apiClient.post('/plugins/coupon/admin/product-redemption-codes', input),
};

// Game Stats plugin (native): anonymous play counts for game portals. Times are
// seconds; "online" means a heartbeat inside the plugin's window (90 seconds by default).
export type GameStatsRangeDays = 7 | 30;

export interface GameStatsOverview {
  day: string;
  online: { total: number; byGame: Record<string, number> };
  today: { sessions: number; players: number; playSeconds: number };
  totals: { sessions: number; playSeconds: number; days: number };
}

export interface GameStatsDay {
  day: string;
  sessions: number;
  players: number;
  playSeconds: number;
}

export interface GameStatsGame {
  gameId: string;
  sessions: number;
  /** Sum of each day's unique players: player keys are salted per day, so a range has no exact distinct count. */
  playerDays: number;
  playSeconds: number;
  online: number;
}

export const gameStatsApi = {
  overview: (): Promise<ApiResponse<GameStatsOverview>> =>
    apiClient.get('/plugins/game-stats/admin/overview'),

  timeseries: (days: GameStatsRangeDays): Promise<ApiResponse<{ days: number; items: GameStatsDay[] }>> =>
    apiClient.get(`/plugins/game-stats/admin/timeseries?days=${days}`),

  games: (days: GameStatsRangeDays): Promise<ApiResponse<{ days: number; today: string; fromDay: string; items: GameStatsGame[] }>> =>
    apiClient.get(`/plugins/game-stats/admin/games?days=${days}`),
};

// Traffic Analytics (core collection): where storefront visits come from. A
// visit opens on the first page view and ends after 30 quiet minutes; its
// channel is decided at read time from the referrer host, UTM tags and click ids.
export const TRAFFIC_CHANNELS = ['paid', 'affiliate', 'ai', 'search', 'social', 'email', 'campaign', 'referral', 'direct'] as const;
export type TrafficChannel = (typeof TRAFFIC_CHANNELS)[number];
export type TrafficDimension = 'source' | 'medium' | 'campaign' | 'referrer' | 'landing' | 'country' | 'device' | 'host' | 'page';
export type TrafficRangeDays = 7 | 30 | 90;

export interface TrafficFigures {
  visitors: number;
  visits: number;
  views: number;
  /** Share of visits that left after one page, 0..1. */
  bounceRate: number;
  avgVisitSeconds: number;
}

export interface TrafficDay {
  day: string;
  visitors: number;
  visits: number;
  views: number;
}

export interface TrafficReport {
  period: { from: string; to: string };
  host: string | null;
  rulesVersion: number;
  rulesUpdatedAt: string | null;
  /** Why page views are or are not being counted right now. */
  collection: 'on' | 'paused' | 'plugin-off';
  summary: TrafficFigures;
  daily: TrafficDay[];
  channels: Array<TrafficFigures & { channel: TrafficChannel }>;
}

/** Whole days `YYYYMMDD` in the viewer's zone; `tz` is minutes east of UTC. */
export interface TrafficPeriod {
  from: string;
  to: string;
  tz: number;
  host?: string;
}

export interface TrafficSourceRow extends TrafficFigures {
  value: string;
  /** The one channel these visits came from, or null when there was more than one. */
  channel: TrafficChannel | null;
}

export interface TrafficPageRow {
  value: string;
  views: number;
}

export interface TrafficBreakdown {
  dimension: TrafficDimension;
  period: { from: string; to: string };
  host: string | null;
  channel: TrafficChannel | null;
  total: number;
  /** Page views per path for the `page` dimension; visits for every other one. */
  rows: TrafficSourceRow[] | TrafficPageRow[];
}

export interface TrafficChannelRules {
  version: number;
  ai: string[];
  search: string[];
  searchExclude: string[];
  social: string[];
  email: string[];
  paidMediums: string[];
  paidClickParams: string[];
  emailMediums: string[];
  socialMediums: string[];
}

export interface TrafficRules {
  rules: TrafficChannelRules;
  updatedAt: string | null;
  channels: TrafficChannel[];
}

/** System setting a merchant uses to pause collection without uninstalling the plugin. */
export const TRAFFIC_COLLECTION_SETTING = 'traffic.collection.enabled';

export const trafficApi = {
  report: (period: TrafficPeriod): Promise<ApiResponse<TrafficReport>> =>
    apiClient.get('/admin/traffic/report', { params: period }),

  breakdown: (
    dimension: TrafficDimension,
    period: TrafficPeriod & { channel?: TrafficChannel; limit?: number; offset?: number },
  ): Promise<ApiResponse<TrafficBreakdown>> =>
    apiClient.get('/admin/traffic/breakdown', { params: { dim: dimension, ...period } }),

  rules: (): Promise<ApiResponse<TrafficRules>> => apiClient.get('/admin/traffic/rules'),

  replaceRules: (rules: TrafficChannelRules): Promise<ApiResponse<TrafficRules>> =>
    apiClient.put('/admin/traffic/rules', rules),
};
