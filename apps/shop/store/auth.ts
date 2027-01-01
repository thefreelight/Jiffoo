import { passkeyLogin } from 'shared/api/passkeys';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { type UserProfile } from 'shared';
import { authApi, accountApi, apiClient } from '@/lib/api';
import { parentDomainAuthCookieEnabled } from '@/lib/auth-cookie-policy';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';

export async function associateAffiliateVisitor(): Promise<void> {
  if (isSelfHostedShop()) return;
  if (typeof document === 'undefined') return;
  const match = document.cookie.match(/(?:^|;\s*)bokmoo_affiliate_visitor=([^;]+)/);
  const visitorId = match?.[1] ? decodeURIComponent(match[1]) : '';
  if (!visitorId) return;
  try {
    const response = await apiClient.post('/plugins/affiliate/store/attributions/associate', { visitorId });
    if (response.success) document.cookie = 'bokmoo_affiliate_visitor=; Path=/; Max-Age=0; Secure; SameSite=Lax';
  } catch {
    // Keep the visitor cookie so a later authenticated session can retry.
  }
}

interface AuthState {
  user: UserProfile | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
}

interface AuthActions {
  login: (email: string, password: string, usePasskey?: boolean) => Promise<void>;
  register: (data: { email: string; password: string; username?: string; firstName: string; lastName: string }) => Promise<{ emailVerified: boolean }>;
  logout: () => void;
  getProfile: () => Promise<void>;
  updateProfile: (data: Partial<UserProfile>) => Promise<void>;
  changePassword: (data: { currentPassword: string; newPassword: string }) => Promise<void>;

  // Email verification removed per Alpha Gate




  // Manual auth state setting (for OAuth callbacks)
  setUser: (user: UserProfile) => void;
  setAuthenticated: (authenticated: boolean) => void;

  clearError: () => void;
  setLoading: (loading: boolean) => void;
  /**
   * Rehydrate the session from an existing token without credentials: this
   * host's own, or the one a sibling subdomain's sign-in left in the family
   * cookie (the client reads both). No-op when already authenticated or when
   * no token exists anywhere — in which case a persisted "authenticated" is
   * yesterday's page and is dropped. A token that fails profile lookup is
   * cleared everywhere so stale sessions cannot linger.
   */
  bootstrapSession: () => Promise<void>;
}

export const useAuthStore = create<AuthState & AuthActions>()(
  persist(
    (set, get) => ({
      // State
      user: null,
      isAuthenticated: false,
      isLoading: false,
      error: null,

      // Actions
      login: async (email: string, password: string, usePasskey = false) => {
        try {
          set({ isLoading: true, error: null });

          const response = usePasskey ? await passkeyLogin(apiClient, 'shop') : await authApi.login(email, password);
          if (usePasskey && response.success && response.data?.access_token) {
            authApi.storeSession(response.data.access_token, response.data.refresh_token);
          }

          if (response.success && response.data) {
            // AuthClient handles token storage, we just need the profile
            try {
              const profileResponse = await accountApi.getProfile();
              if (profileResponse.success && profileResponse.data) {
                const user = profileResponse.data;

                set({
                  user: user as unknown as UserProfile,
                  isAuthenticated: true,
                  isLoading: false,
                  error: null,
                });
              } else {
                set({
                  user: null,
                  isAuthenticated: true,
                  isLoading: false,
                  error: null,
                });
              }
            } catch {
              set({
                user: null,
                isAuthenticated: true,
                isLoading: false,
                error: null,
              });
            }

            await associateAffiliateVisitor();
          } else {
            throw Object.assign(new Error(response.error?.message || 'Login failed'), {
              code: response.error?.code,
            });
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Login failed',
          });
          throw error;
        }
      },

      register: async (data: { email: string; password: string; username?: string; firstName: string; lastName: string }) => {
        try {
          set({ isLoading: true, error: null });

          const [emailPrefix = 'creator', emailDomain = 'imagic'] = data.email.split('@');
          const displayParts = emailPrefix.replace(/[._-]+/g, ' ').trim().split(/\s+/).filter(Boolean);
          const firstName = data.firstName.trim() || displayParts[0] || 'Creator';
          const lastName = data.lastName.trim() || displayParts.slice(1).join(' ') || 'Studio';
          const generatedUsername =
            `${emailPrefix}.${emailDomain}`
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, '.')
              .replace(/^\.+|\.+$/g, '')
              .slice(0, 64) || 'creator';
          const username = data.username?.trim() || generatedUsername;

          const registerData = {
            email: data.email,
            password: data.password,
            username,
            firstName,
            lastName,
          };

          const response = await authApi.register(registerData);

          if (response.success && response.data) {
            const emailVerified = response.data.user?.emailVerified !== false;
            if (!emailVerified) {
              await authApi.logout();
              set({ user: null, isAuthenticated: false, isLoading: false, error: null });
              return { emailVerified: false };
            }
            try {
              const profileResponse = await accountApi.getProfile();
              if (profileResponse.success && profileResponse.data) {
                const user = profileResponse.data;

                set({
                  user: user as unknown as UserProfile,
                  isAuthenticated: true,
                  isLoading: false,
                  error: null,
                });
              } else {
                set({
                  user: null,
                  isAuthenticated: true,
                  isLoading: false,
                  error: null,
                });
              }
            } catch {
              set({
                user: null,
                isAuthenticated: true,
                isLoading: false,
                error: null,
              });
            }
            await associateAffiliateVisitor();
            return { emailVerified: true };
          } else {
            throw Object.assign(new Error(response.error?.message || 'Registration failed'), {
              code: response.error?.code,
            });
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Registration failed',
          });
          throw error;
        }
      },

      logout: () => {
        // Clear tokens via API
        authApi.logout().catch(() => {
          // Ignore errors on logout
        });

        // Clear local storage persistence
        if (typeof window !== 'undefined') {
          localStorage.removeItem('cart-storage');
          localStorage.removeItem('auth-storage');
        }

        // Reset store state
        set({
          user: null,
          isAuthenticated: false,
          error: null,
        });

        // Reset cart store (dynamic import to avoid circular dependency)
        if (typeof window !== 'undefined') {
          setTimeout(() => {
            import('@/store/cart').then(({ useCartStore }) => {
              const { resetCart } = useCartStore.getState();
              resetCart();
            });
          }, 0);
        }
      },

      getProfile: async () => {
        try {
          set({ isLoading: true, error: null });

          const response = await accountApi.getProfile();

          if (response.success && response.data) {
            set({
              user: response.data as unknown as UserProfile,
              isLoading: false,
              error: null,
            });
          } else {
            throw new Error(response.error?.message || 'Failed to get profile');
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Failed to get profile',
          });

          if ((error as { response?: { status?: number } }).response?.status === 401) {
            get().logout();
          }
        }
      },

      updateProfile: async (data: Partial<UserProfile>) => {
        try {
          set({ isLoading: true, error: null });

          const response = await accountApi.updateProfile(data);

          if (response.success && response.data) {
            set({
              user: response.data as unknown as UserProfile,
              isLoading: false,
              error: null,
            });
          } else {
            throw new Error(response.error?.message || 'Failed to update profile');
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Failed to update profile',
          });
          throw error;
        }
      },



      setUser: (user: UserProfile) => {
        set({ user });
      },

      setAuthenticated: (authenticated: boolean) => {
        set({ isAuthenticated: authenticated });
      },

      bootstrapSession: async () => {
        if (typeof window === 'undefined') return;
        const current = get();
        if (isSelfHostedShop()) {
          if (current.isLoading) return;
          try {
            const session = await accountApi.getProfile();
            if (get().isLoading || get().user !== current.user || get().isAuthenticated !== current.isAuthenticated) return;
            if (session.success && session.data) {
              set({ user: session.data as unknown as UserProfile, isAuthenticated: true, error: null });
            } else if (['UNAUTHORIZED', 'INVALID_TOKEN', 'SESSION_REVOKED', 'REFRESH_FAILED', 'ACCOUNT_INACTIVE'].includes(session.error?.code ?? '')) {
              set({ user: null, isAuthenticated: false, error: null });
            }
          } catch {
            // Only a Core authentication rejection proves that the session has ended.
          }
          return;
        }
        const sharedCookie = parentDomainAuthCookieEnabled();
        if (!apiClient.getToken()) {
          // Signed out everywhere this host can see — here, or on the sibling whose session it had followed.
          // The state yesterday's page left behind must not keep showing it signed in.
          if (current.isAuthenticated) set({ user: null, isAuthenticated: false, error: null });
          return;
        }
        if (current.isLoading) return;
        const initialToken = apiClient.getToken();

        try {
          const profileResponse = await accountApi.getProfile();
          if (get().isLoading || get().user !== current.user) return;
          if (profileResponse.success && profileResponse.data) {
            set({
              user: profileResponse.data as unknown as UserProfile,
              isAuthenticated: true,
              error: null,
            });
            return;
          }
          if (!['UNAUTHORIZED', '1101', 'TOKEN_EXPIRED', 'AUTH_REQUIRED'].includes(profileResponse.error?.code ?? '')) return;
          if (initialToken !== apiClient.getToken()) return;
        } catch {
          // Network failures do not prove that the account signed out.
          return;
        }

        // Token exists but is no longer valid: clear it everywhere so the
        // stale session cannot resurrect on sibling subdomains either.
        try {
          window.localStorage.removeItem('auth_token');
        } catch {
          // Storage unavailable.
        }
        // A storefront that does not share the family cookie never wrote one
        // and must not delete a sibling's: a token that belongs to another host
        // of the same family is not this store's to clear.
        if (sharedCookie && typeof document !== 'undefined') {
          const labels = window.location.hostname.split('.').filter(Boolean);
          const domain = labels.length >= 2 ? labels.slice(-2).join('.') : null;
          const maxAge = 'Path=/; Max-Age=0';
          document.cookie = `auth_token=; ${maxAge}`;
          if (domain && window.location.hostname !== 'localhost') {
            document.cookie = `auth_token=; Domain=${domain}; ${maxAge}`;
          }
        }
        set({ user: null, isAuthenticated: false, error: null });
      },

      clearError: () => {
        set({ error: null });
      },

      changePassword: async (data: { currentPassword: string; newPassword: string }) => {
        try {
          set({ isLoading: true, error: null });

          const response = await authApi.changePassword(data);

          if (response.success) {
            set({
              isLoading: false,
              error: null,
            });
          } else {
            throw new Error(response.error?.message || 'Failed to change password');
          }
        } catch (error: unknown) {
          set({
            isLoading: false,
            error: (error as { response?: { data?: { message?: string } }; message?: string }).response?.data?.message || (error as { message?: string }).message || 'Failed to change password',
          });
          throw error;
        }
      },

      // Email verification logic removed for Alpha Gate (Direct Registration only)


      setLoading: (loading: boolean) => {
        set({ isLoading: loading });
      },
    }),
    {
      name: 'auth-storage',
      partialize: (state) => ({
        user: state.user,
        isAuthenticated: state.isAuthenticated,
      }),
    }
  )
);
