/**
 * Admin Analytics & Operations API — dashboard, health, inventory forecasting,
 * error tracking, game stats, and traffic reports.
 */

import type {
  Order,
  HealthMetricsResponse,
  HealthSummaryResponse,
} from '../types';
import {
  apiClient,
  type ApiResponse,
  type PageResult,
} from './client';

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
  /**
   * What was paid, by what an order is for the figures: a sale, or an order an administrator
   * marked a gift or a test. The sales figures count the sales alone; the marked orders are
   * reported here beside them, and the three together are everything that was paid.
   * Cloudflare Native reports it; absent elsewhere.
   */
  sales?: {
    /** The paid orders of the period, by kind. */
    period: SalesByKind;
    /** The same over all time. */
    allTime: SalesByKind;
    /** Every order that carries a mark, paid or not. */
    marked: { gift: number; test: number };
  };
}

export interface PaidOfAKind {
  orders: number;
  /** What those orders were paid, in the currency of their scope; orders in another currency count and are not summed. */
  revenue: number;
}

export interface SalesByKind {
  /** The currency the three amounts are in. */
  currency: string;
  normal: PaidOfAKind;
  gift: PaidOfAKind;
  test: PaidOfAKind;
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
