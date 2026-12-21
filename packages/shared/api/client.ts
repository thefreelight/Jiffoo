/**
 * Unified API Client
 * Provides consistent API interface for all frontend applications
 */

import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse, AxiosError } from 'axios';
import { envConfig } from '../config/env';
import { API_ENDPOINTS } from '../src/utils/constants';
import { StorageAdapter, StorageAdapterFactory } from './storage-adapters';

// API Response type - Import from shared types for consistency
import type { ApiResponse as SharedApiResponse } from '../src/types/api';
export type ApiResponse<T = any> = SharedApiResponse<T>;

function isPluginGatewayUrl(value: string): boolean {
  try {
    const path = new URL(value, 'http://core.invalid').pathname;
    return /^\/api\/v1\/extensions\/plugin\/[^/]+\/(?:api(?:\/|$)|health$|manifest$)/.test(path);
  } catch {
    return false;
  }
}

function pluginBusinessError(body: unknown): ApiResponse<never>['error'] {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const value = body as { success?: unknown; error?: { code?: unknown; message?: unknown } };
  const code = value.error?.code;
  const message = value.error?.message;
  if (value.success !== false || typeof code !== 'string' || !code.trim() || code.length > 128
    || typeof message !== 'string' || !message.trim() || message.length > 512
    || Array.from(message).some(character => {
      const point = character.charCodeAt(0);
      return point < 32 && point !== 9 && point !== 10 && point !== 13 || point === 127;
    })) return undefined;
  return { code, message };
}

export function isAuthRejection(status: number | undefined, code: string | undefined): boolean {
  return status === 401 && ['UNAUTHORIZED', 'INVALID_TOKEN', 'SESSION_REVOKED', 'REFRESH_FAILED', 'NO_REFRESH_TOKEN', 'LOGIN_FAILED'].includes(code ?? '')
    || status === 403 && code === 'ACCOUNT_INACTIVE';
}

/**
 * Normalize a 2xx response body into the ApiResponse envelope.
 * Self-hosted / native-core deployments may serve snapshot routes
 * (store context, active theme) as the bare payload without the
 * {success, data} envelope; wrap those so callers checking
 * `response.success` keep working. Bodies that already carry an
 * explicit `success` field pass through untouched.
 */
export function normalizeApiResponse<T = any>(body: unknown): ApiResponse<T> {
  if (
    body !== null &&
    typeof body === 'object' &&
    (body as Record<string, unknown>).success === undefined
  ) {
    const wrapped = { success: true, data: body } as ApiResponse<T>;
    const message = (body as Record<string, unknown>).message;
    if (typeof message === 'string') {
      wrapped.message = message;
    }
    return wrapped;
  }
  return body as ApiResponse<T>;
}

// Paginated response type
export interface PaginatedResponse<T = any> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  };
}

// Authentication related types
export type LoginCredentials =
  | { identifier: string; password: string; email?: never }
  | { email: string; password: string; identifier?: never };

export interface RegisterData {
  email: string;
  password: string;
  username: string;
  firstName?: string;
  lastName?: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
}

export interface UserProfile {
  id: string;
  email: string;
  username: string;
  firstName?: string;
  lastName?: string;
  avatar?: string;
  phone?: string;
  dateOfBirth?: string;
  gender?: 'MALE' | 'FEMALE' | 'OTHER';
  preferredLanguage?: string;
  timezone?: string;
  role: string;
  permissions?: string[];
  // Own profile only: false marks an identity-only account (social sign-in
  // without a password), driving the settings page "Set password" mode.
  passwordSet?: boolean;
  // Resolved admin identity (present for staff/admin accounts)
  adminRole?: string | null;
  adminStatus?: string | null;
  isOwner?: boolean;
  admin?: {
    role: string;
    status: string;
    isOwner?: boolean;
  } | null;
  isActive: boolean;
  requiresPasswordRotation?: boolean;
  createdAt: string;
  updatedAt: string;
  lastLoginAt?: string | null;
}

// API Client Configuration
export interface ApiClientConfig {
  baseURL?: string;
  timeout?: number;
  withCredentials?: boolean;
  defaultHeaders?: Record<string, string>;
  onSessionExpired?: () => void;
  loginPath?: string; // Custom login page path
}

/**
 * Unified API Client Class
 */
export class ApiClient {
  private axiosInstance: AxiosInstance;
  protected storage: StorageAdapter;
  protected tokenKey: string = 'auth_token';
  protected refreshTokenKey: string = 'refresh_token';
  // A guest shopper's session lives beside an account's tokens and is never taken for one: the
  // store decides "signed in" from the account token alone. The guest keys are not among those
  // mirrored into the family cookie, so a guest stays on the host that opened the session.
  protected guestTokenKey: string = 'guest_token';
  protected guestRefreshTokenKey: string = 'guest_refresh_token';
  protected guestInstallIdKey: string = 'guest_install_id';
  private guestSessionPromise: Promise<boolean> | null = null;
  private lastRotation?: { from: string; to: string };
  private refreshPromise: Promise<string | null> | null = null;
  private loginPath: string;
  private readonly onSessionExpired?: () => void;

  constructor(config: ApiClientConfig = {}, storage?: StorageAdapter) {
    this.onSessionExpired = config.onSessionExpired;
    this.loginPath = config.loginPath || '/login';
    this.storage = storage || StorageAdapterFactory.create();

    // Ensure defaultHeaders are correctly set
    const defaultHeaders = config.defaultHeaders || {};

    this.axiosInstance = axios.create({
      baseURL: config.baseURL || envConfig.getApiServiceBaseUrl(),
      timeout: config.timeout || 10000,
      withCredentials: config.withCredentials ?? true,
      headers: {
        'Content-Type': 'application/json',
        ...defaultHeaders,
      },
    });

    // Debug logs (development environment only)
    if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
      console.log('[ApiClient] Created with config:', {
        baseURL: this.axiosInstance.defaults.baseURL,
        headers: this.axiosInstance.defaults.headers,
      });
    }

    this.setupInterceptors();
  }

  private setupInterceptors(): void {
    // Request Interceptor - Add Auth Token
    this.axiosInstance.interceptors.request.use(
      (config) => {
        const token = this.getToken() ?? this.guestTokenFor(config.url);
        if (token) {
          config.headers.Authorization = `Bearer ${token}`;
        }

        // Debug logs
        if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
          console.log('[ApiClient] Executing request:', {
            url: config.url,
            method: config.method,
            headers: config.headers,
          });
        }

        return config;
      },
      (error) => {
        return Promise.reject(error);
      }
    );

    // Response Interceptor - Handle Auth Errors and Token Refresh
    this.axiosInstance.interceptors.response.use(
      (response) => response,
      async (error: AxiosError) => {
        const originalRequest = error.config as AxiosRequestConfig & {
          _retry?: boolean;
          _transientRetryCount?: number;
        };
        const requestUrl = originalRequest?.url ?? '';
        const isLoginRequest = /\/auth\/login(?:\?|$)/.test(requestUrl);

        // Transient network failures (request timeout, connection dropped
        // before any HTTP response) are retried for idempotent GET requests
        // so a single slow request does not surface as a hard error.
        const transientRetryableCodes = new Set(['ECONNABORTED', 'ETIMEDOUT', 'ERR_NETWORK']);
        const isIdempotentGet = (originalRequest?.method ?? '').toLowerCase() === 'get';
        const isTransientNetworkError = !error.response && transientRetryableCodes.has(error.code ?? '');
        const transientRetryCount = originalRequest?._transientRetryCount ?? 0;
        const maxTransientRetries = 2;

        if (isIdempotentGet && isTransientNetworkError && transientRetryCount < maxTransientRetries) {
          originalRequest._transientRetryCount = transientRetryCount + 1;
          const delayMs = 300 * 2 ** transientRetryCount;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          return this.axiosInstance(originalRequest);
        }

        const refreshing = /\/auth\/refresh(?:\?|$)/.test(requestUrl);
        if (error.response?.status === 401 && originalRequest && !originalRequest._retry && !isLoginRequest && !refreshing
          && !isPluginGatewayUrl(this.axiosInstance.getUri(originalRequest))) {
          // A response for a previous session must never replay a write under a new account.
          const sent = originalRequest.headers?.Authorization;
          const current = this.getToken() ?? this.guestTokenFor(requestUrl);
          if (this.onSessionExpired && sent !== (current ? `Bearer ${current}` : undefined)) {
            // A slower concurrent 401 can arrive after the shared refresh completed.
            if (this.lastRotation && sent === 'Bearer ' + this.lastRotation.from && current === this.lastRotation.to) {
              return this.axiosInstance(originalRequest);
            }
            return Promise.reject(new Error('Session changed. Please retry.'));
          }
          originalRequest._retry = true;

          // A guest session that ran out is opened again — under the same shopper — and the
          // request is sent once more. It is not the moment to send anyone to a sign-in page.
          if (!this.getToken() && this.getGuestToken()) {
            this.clearGuestSession();
            return (await this.openGuestSession()) ? this.axiosInstance(originalRequest) : Promise.reject(error);
          }

          try {
            const refreshResult = await this.refreshToken();
            if (refreshResult) {
              // Retry original request
              return this.axiosInstance(originalRequest);
            }
          } catch (refreshError) {
            if (this.onSessionExpired || !axios.isAxiosError(refreshError) ||
              !isAuthRejection(refreshError.response?.status, refreshError.response?.data?.error?.code)) {
              return Promise.reject(refreshError);
            }
            // Refresh failed, clear auth and redirect to login
            this.clearAuth();
            if (typeof window !== 'undefined') {
              // Auto-detect locale from current URL path
              const pathSegments = window.location.pathname.split('/').filter(Boolean);
              const possibleLocale = pathSegments[0];
              // Support locale patterns: en, zh, zh-CN, zh-Hant, en-US, etc.
              const isLocale = /^[a-z]{2}(-[A-Z][a-z]{3})?(-[A-Z]{2})?$/.test(possibleLocale);
              const locale = isLocale ? possibleLocale : 'en';

              // Construct login path with locale
              const loginPathWithLocale = `/${locale}${this.loginPath}`;
              window.location.href = loginPathWithLocale;
            }
          }
        }

        return Promise.reject(error);
      }
    );
  }

  // Token Management (OAuth2 SPA Standard)
  protected getToken(): string | null {
    return this.storage.getItem(this.tokenKey);
  }

  protected setToken(token: string): void {
    this.storage.setItem(this.tokenKey, token);
  }

  protected removeToken(): void {
    this.storage.removeItem(this.tokenKey);
  }

  // Clear all authentication info
  public clearAuth(): void {
    this.lastRotation = undefined;
    this.removeToken();
    this.removeRefreshToken();

    // Clear legacy auth status flags
    if (typeof window !== 'undefined') {
      localStorage.removeItem('auth_status');
    }
  }

  // Refresh Token Management
  protected getRefreshToken(): string | null {
    return this.storage.getItem(this.refreshTokenKey);
  }

  protected setRefreshToken(refreshToken: string): void {
    this.storage.setItem(this.refreshTokenKey, refreshToken);
  }

  protected removeRefreshToken(): void {
    this.storage.removeItem(this.refreshTokenKey);
  }

  // Guest shopper session
  protected getGuestToken(): string | null {
    return this.storage.getItem(this.guestTokenKey);
  }

  /** Forget the guest session. An account's tokens are not touched. */
  public clearGuestSession(): void {
    this.storage.removeItem(this.guestTokenKey);
    this.storage.removeItem(this.guestRefreshTokenKey);
  }

  /**
   * The guest token for a request, when the client holds no account token. The sign-in routes
   * are left alone: a guest session has nothing to do there.
   */
  private guestTokenFor(url?: string): string | null {
    if (url && /(^|\/)auth\//.test(url.split('?')[0])) return null;
    return this.getGuestToken();
  }

  /** Ask for the guest session and keep it; calls made together share one request. */
  protected async openGuestSession(): Promise<boolean> {
    if (!this.guestSessionPromise) {
      this.guestSessionPromise = this.requestGuestSession().finally(() => {
        this.guestSessionPromise = null;
      });
    }
    return this.guestSessionPromise;
  }

  /** False when the store's core does not offer a guest session or could not be reached; nothing is kept then. */
  private async requestGuestSession(): Promise<boolean> {
    try {
      // Asked for directly: through this client the request would carry the stale token it replaces.
      const response = await axios.post<{ success?: boolean; data?: { access_token?: string; refresh_token?: string } }>(
        `${this.axiosInstance.defaults.baseURL}${API_ENDPOINTS.AUTH.GUEST}`,
        { installId: this.guestInstallId() },
        { withCredentials: true, headers: { 'X-App-Type': 'shop' } },
      );
      const data = response.data?.data;
      if (!response.data?.success || !data?.access_token) return false;
      this.storage.setItem(this.guestTokenKey, data.access_token);
      if (data.refresh_token) this.storage.setItem(this.guestRefreshTokenKey, data.refresh_token);
      return true;
    } catch (error) {
      console.warn('Guest session could not be opened:', error);
      return false;
    }
  }

  /**
   * A random name kept for this browser, so a shopper coming back is the same guest and sees
   * the orders placed before.
   */
  private guestInstallId(): string {
    const kept = this.storage.getItem(this.guestInstallIdKey);
    if (kept) return kept;
    const made = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `guest-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
    this.storage.setItem(this.guestInstallIdKey, made);
    return made;
  }

  // Auth Status Check
  public isAuthenticated(): boolean {
    const token = this.getToken();
    return !!token;
  }

  /**
   * Refresh Auth Token
   */
  private async refreshToken(): Promise<string | null> {
    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.performTokenRefresh();

    try {
      const newToken = await this.refreshPromise;
      return newToken;
    } finally {
      this.refreshPromise = null;
    }
  }

  private async performTokenRefresh(): Promise<string | null> {
    const accessToken = this.getToken();
    const refreshToken = this.getRefreshToken();
    const expire = () => {
      if (this.onSessionExpired && accessToken && this.getToken() === accessToken && this.getRefreshToken() === refreshToken) {
        this.clearAuth();
        this.onSessionExpired();
      }
    };
    try {
      if (!refreshToken) {
        expire();
        return null; // Not logged in
      }

      const response = await axios.post(
        `${this.axiosInstance.defaults.baseURL}/auth/refresh`,
        { refresh_token: refreshToken },
        { withCredentials: true, timeout: this.axiosInstance.defaults.timeout }
      );

      if (this.onSessionExpired && (this.getToken() !== accessToken || this.getRefreshToken() !== refreshToken)) {
        throw new Error('Session changed. Please retry.');
      }
      if (response.data.success && response.data.data) {
        const { access_token, refresh_token } = response.data.data;

        if (access_token) {
          if (this.onSessionExpired && accessToken) this.lastRotation = { from: accessToken, to: access_token };
          this.setToken(access_token);
        }
        if (refresh_token) {
          this.setRefreshToken(refresh_token);
        }

        if (access_token) return access_token;
        if (!this.onSessionExpired) return 'refreshed';
      }
      if (this.onSessionExpired) throw new Error('No refreshed session');
    } catch (error) {
      if (this.onSessionExpired) {
        if (axios.isAxiosError(error) && error.response?.status === 401) expire();
        else throw error;
      } else {
        throw error;
      }
    }

    return null;
  }

  // Generic Request Method
  public async request<T = any>(config: AxiosRequestConfig): Promise<ApiResponse<T>> {
    try {
      const response: AxiosResponse<ApiResponse<T>> = await this.axiosInstance(config);
      return normalizeApiResponse<T>(response.data);
    } catch (error) {
      if (axios.isAxiosError(error)) {
        const status = error.response?.status;
        const gateway = isPluginGatewayUrl(this.axiosInstance.getUri(config));
        if (gateway && status !== undefined && status >= 400 && status < 500) {
          const business = pluginBusinessError(error.response?.data);
          return {
            success: false,
            httpStatus: status,
            pluginBusinessError: business !== undefined,
            error: business ?? { code: 'REQUEST_FAILED', message: 'Request failed' },
          };
        }
        const apiError = error.response?.data as ApiResponse<T>;
        if (apiError) {
          return { ...apiError, httpStatus: status, ...(gateway ? { pluginBusinessError: false } : {}) };
        }

        return {
          success: false,
          httpStatus: error.response?.status,
          error: {
            code: 'REQUEST_FAILED',
            message: error.message
          },
          message: error.response?.statusText || 'Request failed',
        };
      }

      return {
        success: false,
        error: {
          code: 'UNKNOWN_ERROR',
          message: 'An unexpected error occurred'
        },
        message: 'An unexpected error occurred',
      };
    }
  }

  // HTTP Helper Methods
  public async get<T = any>(url: string, config?: AxiosRequestConfig): Promise<ApiResponse<T>> {
    return this.request<T>({ ...config, method: 'GET', url });
  }

  public async post<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<ApiResponse<T>> {
    return this.request<T>({ ...config, method: 'POST', url, data });
  }

  public async put<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<ApiResponse<T>> {
    return this.request<T>({ ...config, method: 'PUT', url, data });
  }

  public async patch<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<ApiResponse<T>> {
    return this.request<T>({ ...config, method: 'PATCH', url, data });
  }

  public async delete<T = any>(url: string, config?: AxiosRequestConfig): Promise<ApiResponse<T>> {
    return this.request<T>({ ...config, method: 'DELETE', url });
  }
}
