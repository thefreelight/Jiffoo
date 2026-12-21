/**
 * Admin System API — authentication, account profile, system upgrades,
 * settings, and staff RBAC management.
 */

import type { AuthBootstrapStatus } from 'shared/src/types/auth';
import {
  apiClient,
  type ApiResponse,
  type PageResult,
  type UserProfile,
} from './client';

export type SystemSettingsMap = Record<string, unknown>;


export interface AccountProfile {
  id: string;
  email: string;
  username: string;
  avatar: string | null;
  createdAt: string;
  updatedAt: string;
}


const isSelfHostedAdmin = () => process.env.NEXT_PUBLIC_JIFFOO_DEPLOYMENT === 'self-hosted';
const adminAuthPath = (operation: string) => isSelfHostedAdmin()
  ? `/auth/${operation}`
  : `/admin/auth/${operation}`;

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
    }>(adminAuthPath('login'), {
      identifier, password, ...(isSelfHostedAdmin() ? { surface: 'admin' } : {}),
    }, { withCredentials: true });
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

  me: (): Promise<ApiResponse<UserProfile>> => apiClient.get(adminAuthPath('me')),

  bootstrapStatus: (): Promise<ApiResponse<AuthBootstrapStatus>> =>
    apiClient.get('/auth/bootstrap-status'),

  logout: async () => {
    try {
      return await apiClient.post<void>(adminAuthPath('logout'), {}, { withCredentials: true });
    } finally {
      apiClient.clearAuth();
    }
  },

  refreshToken: () => apiClient.post(adminAuthPath('refresh'), {
    refresh_token: apiClient.getRefreshToken(),
  }, { withCredentials: true }),

  changePassword: async (currentPassword: string, newPassword: string): Promise<ApiResponse<{ passwordChanged: boolean; changedAt: string }>> => {
    const response = await apiClient.post<{
      passwordChanged: boolean; changedAt: string; access_token?: string; refresh_token?: string;
    }>(adminAuthPath('change-password'), { currentPassword, newPassword });
    if (isSelfHostedAdmin() && response.success && response.data?.access_token) {
      apiClient.setToken(response.data.access_token);
      if (response.data.refresh_token) {
        (apiClient as unknown as { setRefreshToken: (token: string) => void }).setRefreshToken(response.data.refresh_token);
      }
    }
    return response;
  },
};

export const accountApi = {
  getProfile: (): Promise<ApiResponse<AccountProfile>> =>
    apiClient.get('/account/profile'),

  updateProfile: (data: { username?: string; avatar?: string }): Promise<ApiResponse<AccountProfile>> =>
    apiClient.put('/account/profile', data),

  updateEmail: (newEmail: string, currentPassword: string): Promise<ApiResponse<AccountProfile>> =>
    apiClient.put('/account/email', { newEmail, currentPassword }),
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
