import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserStorageAdapter } from '../../../../packages/shared/api/storage-adapters';

const ORIGINAL_ENV = { ...process.env };

const getProfileMock = vi.fn();

vi.mock('@/lib/api', () => ({
  accountApi: {
    getProfile: (...args: unknown[]) => getProfileMock(...args),
  },
  authApi: {
    login: vi.fn(),
    register: vi.fn(),
    logout: vi.fn(),
    changePassword: vi.fn(),
  },
  apiClient: {
    post: vi.fn(),
    // the real rule for which token a page sends: its own, or the family cookie's
    getToken: () => new BrowserStorageAdapter().getItem('auth_token'),
  },
}));

async function loadAuthStore() {
  vi.resetModules();
  const mod = await import('@/store/auth');
  return mod.useAuthStore;
}

describe('auth store bootstrapSession (cross-subdomain rehydrate)', () => {
  beforeEach(() => {
    getProfileMock.mockReset();
    window.localStorage.clear();
    document.cookie = 'auth_token=; Path=/; Max-Age=0';
  });

  afterEach(() => {
    window.localStorage.clear();
    document.cookie = 'auth_token=; Path=/; Max-Age=0';
    process.env = { ...ORIGINAL_ENV };
    vi.resetModules();
  });

  it('restores the session from a shared token when the store is empty', async () => {
    window.localStorage.setItem('auth_token', 'shared.jwt');
    getProfileMock.mockResolvedValue({
      success: true,
      data: { id: 'u1', email: 'user@bokmoo.com', username: 'user' },
    });

    const useAuthStore = await loadAuthStore();
    await useAuthStore.getState().bootstrapSession();

    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(true);
    expect(state.user?.email).toBe('user@bokmoo.com');
    expect(getProfileMock).toHaveBeenCalledTimes(1);
  });

  it('clears the token everywhere when the profile lookup fails', async () => {
    document.cookie = 'auth_token=stale.jwt; Path=/';
    getProfileMock.mockResolvedValue({ success: false, error: { code: '1101', message: 'unauthorized' } });

    const useAuthStore = await loadAuthStore();
    await useAuthStore.getState().bootstrapSession();

    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.user).toBeNull();
    expect(window.localStorage.getItem('auth_token')).toBeNull();
    expect(document.cookie).not.toContain('stale.jwt');
  });

  it('is a no-op without any token', async () => {
    const useAuthStore = await loadAuthStore();
    await useAuthStore.getState().bootstrapSession();

    expect(getProfileMock).not.toHaveBeenCalled();
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
  });

  it('restores the session a sibling subdomain left in the family cookie, and keeps the cookie', async () => {
    // signed in on bokmoo.com, then opening esim.bokmoo.com: nothing in this host's storage, the token in the cookie
    document.cookie = 'auth_token=from.bokmoo.com; Path=/';
    getProfileMock.mockResolvedValue({
      success: true,
      data: { id: 'u1', email: 'user@bokmoo.com', username: 'user' },
    });

    const useAuthStore = await loadAuthStore();
    await useAuthStore.getState().bootstrapSession();

    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(true);
    expect(state.user?.email).toBe('user@bokmoo.com');
    expect(getProfileMock).toHaveBeenCalledTimes(1);
    expect(document.cookie, 'the sibling’s session is left for the next page').toContain('from.bokmoo.com');
    expect(window.localStorage.getItem('auth_token'), 'nothing is copied into this host').toBeNull();
  });

  it('does not keep showing yesterday’s sign-in once no token is left anywhere', async () => {
    // signed out on the sibling whose session this host followed: the persisted state still says signed in
    const useAuthStore = await loadAuthStore();
    useAuthStore.setState({ isAuthenticated: true, user: { id: 'u1' } as never });
    await useAuthStore.getState().bootstrapSession();

    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.user).toBeNull();
    expect(getProfileMock).not.toHaveBeenCalled();
  });

  it('validates a persisted signed-in profile before trusting it', async () => {
    window.localStorage.setItem('auth_token', 'already.in');
    getProfileMock.mockResolvedValue({
      success: true,
      data: { id: 'u1', email: 'user@bokmoo.com' },
    });

    const useAuthStore = await loadAuthStore();
    useAuthStore.setState({ isAuthenticated: true, user: { id: 'u1' } as never });
    await useAuthStore.getState().bootstrapSession();

    expect(getProfileMock).toHaveBeenCalledOnce();
  });
});
