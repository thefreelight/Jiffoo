/**
 * Admin API Client Core
 * Shared HTTP client proxy, ApiResponse unwrapping, and pagination primitives.
 */

import {
  createAdminClient,
  getAdminClient,
  type ApiResponse,
  type ListResult,
  type PageResult,
  type UserProfile,
} from 'shared';

export type { ApiResponse, ListResult, PageResult, UserProfile };

/**
 * Unwrap ApiResponse and throw error if success is false
 * This is the SINGLE SOURCE OF TRUTH for unwrapping in Admin.
 */
export class AdminApiError extends Error {
  code: string;
  details?: unknown;

  constructor(message: string, code: string = 'ERROR', details?: unknown, readonly status = 0,
    readonly source: 'core' | 'plugin-business' = 'core') {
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

  throw new AdminApiError(message, code, details, response.httpStatus, response.pluginBusinessError ? 'plugin-business' : 'core');
}

export interface PaginationParams {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  /** The statuses of a group the list is read over, separated by commas; never together with status. */
  statuses?: string;
  role?: string;
  productType?: string;
  /** The period a list is read over: the first and the last moment, both included. */
  createdFrom?: string;
  createdTo?: string;
  /** The kind of order a list is read over: a sale, a gift or a test. */
  kind?: string;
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
