import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiClient: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
    setToken: vi.fn(),
    setRefreshToken: vi.fn(),
    getRefreshToken: vi.fn(),
    clearAuth: vi.fn(),
  },
}));

vi.mock('shared', () => ({
  createAdminClient: vi.fn(() => mocks.apiClient),
  getAdminClient: vi.fn(() => mocks.apiClient),
}));

import {
  authApi,
  marketApi,
  themesApi,
  upgradeApi,
  unwrapApiResponse,
  cardConnectApi,
} from '../../lib/api';

describe('Admin API productization contracts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses the Core actor contract and keeps its rotated session after a password change', async () => {
    vi.stubEnv('NEXT_PUBLIC_JIFFOO_DEPLOYMENT', 'self-hosted');
    try {
      mocks.apiClient.post
        .mockResolvedValueOnce({ success: true, data: { access_token: 'core-access', refresh_token: 'core-refresh' } })
        .mockResolvedValueOnce({ success: true, data: { access_token: 'new-access', refresh_token: 'new-refresh', passwordChanged: true } })
        .mockResolvedValueOnce({ success: true });
      mocks.apiClient.get.mockResolvedValueOnce({ success: true, data: { id: 'admin-1' } });

      await authApi.login('admin@example.test', 'fixture-password');
      await authApi.me();
      await authApi.changePassword('fixture-password', 'new-fixture-password');
      await authApi.logout();

      expect(mocks.apiClient.post).toHaveBeenNthCalledWith(1,
        '/auth/login', { identifier: 'admin@example.test', password: 'fixture-password', surface: 'admin' }, { withCredentials: true });
      expect(mocks.apiClient.get).toHaveBeenCalledWith('/auth/me');
      expect(mocks.apiClient.post).toHaveBeenNthCalledWith(2,
        '/auth/change-password', { currentPassword: 'fixture-password', newPassword: 'new-fixture-password' });
      expect(mocks.apiClient.setToken).toHaveBeenLastCalledWith('new-access');
      expect(mocks.apiClient.setRefreshToken).toHaveBeenLastCalledWith('new-refresh');
      expect(mocks.apiClient.post).toHaveBeenLastCalledWith('/auth/logout', {}, { withCredentials: true });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps Admin authentication on the admin audience endpoints', async () => {
    mocks.apiClient.post.mockResolvedValue({
      success: true,
      data: {
        access_token: 'admin-access-token',
        refresh_token: 'admin-refresh-token',
        token_type: 'Bearer',
        expires_in: 3600,
      },
    });
    mocks.apiClient.get.mockResolvedValue({ success: true, data: { id: 'admin-1' } });

    await authApi.login('admin@example.com', 'not-a-real-password');
    await authApi.me();
    await authApi.logout();

    expect(mocks.apiClient.post).toHaveBeenCalledWith(
      '/admin/auth/login',
      { identifier: 'admin@example.com', password: 'not-a-real-password' },
      { withCredentials: true },
    );
    expect(mocks.apiClient.setToken).toHaveBeenCalledWith('admin-access-token');
    expect(mocks.apiClient.setRefreshToken).toHaveBeenCalledWith('admin-refresh-token');
    expect(mocks.apiClient.get).toHaveBeenCalledWith('/admin/auth/me');
    expect(mocks.apiClient.post).toHaveBeenCalledWith('/admin/auth/logout', {}, { withCredentials: true });
    expect(mocks.apiClient.clearAuth).toHaveBeenCalled();
  });

  it('keeps release truth fields from the upgrade version endpoint intact', async () => {
    mocks.apiClient.get.mockResolvedValueOnce({
      success: true,
      data: {
        currentVersion: '1.0.35',
        latestVersion: '1.0.35',
        updateAvailable: false,
        deliveryMode: 'image-first',
        runtimeImages: {
          api: 'ghcr.io/thefreelight/jiffoo-api:1.0.35',
          admin: 'ghcr.io/thefreelight/jiffoo-admin:1.0.35',
          shop: 'ghcr.io/thefreelight/jiffoo-shop:1.0.35',
          updater: 'ghcr.io/thefreelight/jiffoo-updater:1.0.35',
        },
        releaseTag: 'v1.0.35-opensource',
        repository: 'thefreelight/Jiffoo',
        manifestUrl: 'https://get.jiffoo.com/releases/core/manifest.json',
        manifestStatus: 'available',
        sourceArchiveUrl: 'https://get.jiffoo.com/jiffoo-source.tar.gz',
        checksumUrl: 'https://get.jiffoo.com/jiffoo-source.tar.gz.sha256',
        oneClickUpgradeSupported: true,
        oneClickUpgradeAvailable: true,
        oneClickUpgradeBlockedReason: null,
        requiresManualIntervention: false,
        recoveryMode: 'automatic-recovery',
      },
    });

    const response = await upgradeApi.getVersion();
    const data = unwrapApiResponse(response);

    expect(mocks.apiClient.get).toHaveBeenCalledWith('/upgrade/version');
    expect(data).toMatchObject({
      currentVersion: '1.0.35',
      latestVersion: '1.0.35',
      deliveryMode: 'image-first',
      runtimeImages: {
        api: 'ghcr.io/thefreelight/jiffoo-api:1.0.35',
        admin: 'ghcr.io/thefreelight/jiffoo-admin:1.0.35',
        shop: 'ghcr.io/thefreelight/jiffoo-shop:1.0.35',
        updater: 'ghcr.io/thefreelight/jiffoo-updater:1.0.35',
      },
      releaseTag: 'v1.0.35-opensource',
      repository: 'thefreelight/Jiffoo',
      manifestUrl: 'https://get.jiffoo.com/releases/core/manifest.json',
      manifestStatus: 'available',
      sourceArchiveUrl: 'https://get.jiffoo.com/jiffoo-source.tar.gz',
      checksumUrl: 'https://get.jiffoo.com/jiffoo-source.tar.gz.sha256',
      oneClickUpgradeSupported: true,
      oneClickUpgradeAvailable: true,
      oneClickUpgradeBlockedReason: null,
      requiresManualIntervention: false,
      recoveryMode: 'automatic-recovery',
    });
  });

  it('uses canonical upgrade action endpoints and target-version payloads', async () => {
    mocks.apiClient.get.mockResolvedValue({ success: true, data: {} });
    mocks.apiClient.post.mockResolvedValue({ success: true, data: {} });

    await upgradeApi.getStatus();
    await upgradeApi.resetStatus();
    await upgradeApi.perform('1.0.36');
    await upgradeApi.check('1.0.36');
    await upgradeApi.backup();

    expect(mocks.apiClient.get).toHaveBeenCalledWith('/upgrade/status');
    expect(mocks.apiClient.post).toHaveBeenCalledWith('/upgrade/status/reset', {});
    expect(mocks.apiClient.post).toHaveBeenCalledWith('/upgrade/perform', { targetVersion: '1.0.36' });
    expect(mocks.apiClient.post).toHaveBeenCalledWith('/upgrade/check', { targetVersion: '1.0.36' });
    expect(mocks.apiClient.post).toHaveBeenCalledWith('/upgrade/backup', {});
  });

  it('sends official market installs through the install handoff with version and activation intent', async () => {
    mocks.apiClient.get.mockResolvedValueOnce({ success: true, data: { items: [] } });
    mocks.apiClient.post.mockResolvedValueOnce({
      success: true,
      data: {
        kind: 'theme-shop',
        slug: 'modelsfind',
        version: '0.1.4',
        source: 'official-market',
      },
    });

    await marketApi.getOfficialCatalog();
    const response = await marketApi.installOfficialExtension('modelsfind', {
      kind: 'theme-shop',
      version: '0.1.4',
      activate: true,
    });

    expect(mocks.apiClient.get).toHaveBeenCalledWith('/admin/market/official-catalog');
    expect(mocks.apiClient.post).toHaveBeenCalledWith(
      '/admin/market/extensions/modelsfind/install',
      {
        kind: 'theme-shop',
        version: '0.1.4',
        activate: true,
      },
      {
        timeout: 120000,
      },
    );
    expect(unwrapApiResponse(response)).toMatchObject({
      slug: 'modelsfind',
      version: '0.1.4',
      source: 'official-market',
    });
  });

  it('uses active installed theme endpoints without client-side slug/version rewrites', async () => {
    mocks.apiClient.get.mockResolvedValue({ success: true, data: {} });
    mocks.apiClient.post.mockResolvedValue({ success: true, data: {} });
    mocks.apiClient.put.mockResolvedValue({ success: true, data: {} });
    mocks.apiClient.delete.mockResolvedValue({ success: true, data: {} });

    await themesApi.getInstalled('shop', 2, 50);
    await themesApi.getActive('shop');
    await themesApi.activate('modelsfind', 'shop', undefined, 'pack');
    await themesApi.updateConfig({ brand: { name: 'ModelsFind' } }, 'shop');
    await themesApi.rollback('shop');
    await themesApi.uninstall('shop', 'modelsfind', 'pack');

    expect(mocks.apiClient.get).toHaveBeenCalledWith('/admin/themes/shop/installed', {
      params: { page: 2, limit: 50 },
    });
    expect(mocks.apiClient.get).toHaveBeenCalledWith('/admin/themes/shop/active');
    expect(mocks.apiClient.post).toHaveBeenCalledWith('/admin/themes/shop/modelsfind/activate', {
      type: 'pack',
    });
    expect(mocks.apiClient.put).toHaveBeenCalledWith('/admin/themes/shop/config', {
      brand: { name: 'ModelsFind' },
    });
    expect(mocks.apiClient.post).toHaveBeenCalledWith('/admin/themes/shop/rollback', {});
    expect(mocks.apiClient.delete).toHaveBeenCalledWith('/extensions/theme-shop/modelsfind');
  });

  it('asks the card plugin for one customer\'s cards on the plugin admin route', async () => {
    mocks.apiClient.get.mockResolvedValue({ success: true, data: { items: [] } });
    await cardConnectApi.getCustomerCards('user-1');
    expect(mocks.apiClient.get).toHaveBeenCalledTimes(1);
    expect(mocks.apiClient.get).toHaveBeenCalledWith(
      '/extensions/plugin/bokmoo-connect/api/admin/customers/user-1/cards',
    );
  });
});
