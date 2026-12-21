import { apiClient, unwrapApiResponse } from './client';

export type CoreProductFilter = { search?: string; status?: 'active' | 'inactive'; categoryId?: string };
export type ProductSelection = { mode: 'ids'; ids: string[] } | { mode: 'filter'; filter: CoreProductFilter; excludeIds?: string[] };
export type BulkPriceMode = { mode: 'amount'; value: string } | { mode: 'percentage'; value: string };
export type BulkPriceRequest = {
  selection: ProductSelection;
  salePrice?: BulkPriceMode;
  compareAtPrice?: BulkPriceMode;
  clearCompareAtPrice?: boolean;
  dryRun?: boolean;
};
export type BulkPriceSkipReason = 'PRICE_NOT_REPRESENTABLE' | 'NEGATIVE_PRICE' | 'COMPARE_AT_BELOW_SALE' | 'COMPARE_AT_MISSING' | 'CHANGED_CONCURRENTLY';
export interface BulkPriceChange {
  variantId: string;
  productId: string;
  productName: string;
  previousSalePrice: number;
  salePrice: number;
  previousCompareAtPrice: number | null;
  compareAtPrice: number | null;
}
export interface BulkPriceVariantSkip {
  variantId: string;
  productId: string;
  productName: string;
  reason: BulkPriceSkipReason;
}
export interface BulkPriceResult {
  matched: number;
  processed: number;
  skippedCount: number;
  skipped: { id: string; name: string; reason: string }[];
  variantsProcessed: number;
  variantsSkippedCount: number;
  variantsSkipped: BulkPriceVariantSkip[];
  changes: BulkPriceChange[];
}
export interface ProductBulkResult { matched: number; processed: number; skippedCount: number; skipped: { id: string; name: string; reason: 'HAS_ORDERS' | 'NOT_FOUND' }[]; processedPreview: { id: string; name: string }[] }
export type ProductBulkAction = 'activate' | 'deactivate' | 'setCategory' | 'delete';
async function exportCsv(path: string, data: unknown, locale: string) {
  return unwrapApiResponse(await apiClient.request<{ blob: Blob; filename: string; count: number; skipped: number }>({ method: 'POST', url: path, data, headers: { 'Accept-Language': locale }, responseType: 'blob',
    transformResponse: [(blob: Blob, headers: Record<string, string>, status?: number) => status === 200
      ? { success: true, data: { blob, filename: /filename="([^"]+)"/.exec(headers['content-disposition'] ?? '')?.[1], count: Number(headers['x-product-count']), skipped: Number(headers['x-product-skipped']) } }
      : { success: false, error: { code: 'REQUEST_FAILED', message: 'Request failed' } }],
  }));
}
export const coreProductActions = {
  bulk: async (action: ProductBulkAction, selection: ProductSelection, options: { dryRun?: boolean; categoryId?: string | null } = {}) => unwrapApiResponse(await apiClient.post<ProductBulkResult>('/admin/products/bulk', { action, selection, ...options })),
  bulkPrices: async (body: BulkPriceRequest) => unwrapApiResponse(await apiClient.post<BulkPriceResult>('/admin/products/bulk-prices', body)),
  export: (selection: ProductSelection, locale: string) => exportCsv('/admin/products/export', { selection }, locale),
};
