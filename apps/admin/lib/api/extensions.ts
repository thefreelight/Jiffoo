/**
 * Admin Extensions API — official marketplace catalog, managed packages,
 * platform connection, plugins, and themes.
 */

import type {
  CommercialPackageProjection,
  ManagedPackageBrandingResponse,
  ManagedPackageStatusResponse,
  PlatformConnectionPollRequest,
  PlatformConnectionStartRequest,
  PlatformConnectionStatus,
} from 'shared';
import type {
  OfficialCatalogSolutionOffer,
  OfficialCatalogSolutionPackageMeta,
} from 'shared/src/extensions/official-catalog';
import type {
  ThemeMeta,
  ActiveTheme,
  PluginMetaWithState,
  PluginConfigMeta,
  PluginState,
} from '../types';
import { corePluginConfigFields } from '../core-plugin-config';
import {
  AdminApiError,
  apiClient,
  isAdminApiError,
  unwrapApiResponse,
  type ApiResponse,
  type PageResult,
} from './client';

export interface ThemeTargetsResponse {
  targets: Array<'shop' | 'admin'>;
}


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

  const configSchema = getPluginConfigFields(parsedManifest?.configSchema ?? detail?.configSchema);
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

function getPluginConfigFields(raw: any): Record<string, any> | undefined {
  return process.env.NEXT_PUBLIC_JIFFOO_DEPLOYMENT === 'self-hosted' ? corePluginConfigFields(raw) : raw ?? undefined;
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
        const configSchema = getPluginConfigFields(parsedManifest?.configSchema ?? plugin?.configSchema);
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
