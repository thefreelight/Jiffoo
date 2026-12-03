/**
 * Admin Growth API — SEO redirects, SEO audits, promotions, tool discoveries,
 * and redemption codes.
 */

import {
  apiClient,
  type ApiResponse,
  type PageResult,
} from './client';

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
