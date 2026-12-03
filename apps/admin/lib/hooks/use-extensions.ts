/**
 * Admin Extensions React Query hooks — official marketplace catalog, managed
 * packages, platform connection, plugins, affiliate workspaces, instances, and themes.
 */

import { useQuery, useMutation, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useT } from 'shared/src/i18n/react';
import type { PageResult } from 'shared';
import {
  apiClient,
  productsApi,
  pluginsApi,
  themesApi,
  marketApi,
  managedPackageApi,
  platformConnectionApi,
  unwrapApiResponse,
  isAdminApiError,
} from '../api';
import type { ThemeMeta, ActiveTheme } from '../types';
import { useLocalizedApiFeedback } from './use-query-helpers';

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
