function getCookie(name: string): string | null {
  if (typeof document === 'undefined') return null;
  const value = `; ${document.cookie}`;
  const parts = value.split(`; ${name}=`);
  if (parts.length === 2) return parts.pop()?.split(';').shift() || null;
  return null;
}

/**
 * Browser token provider for theme apps. It follows the storefront's own
 * client (shared/api/storage-adapters, `pickSessionToken`): a page that
 * signed in itself keeps a refresh token beside its access token and sends
 * its own token; a page that holds none of its own — or only a copy an
 * earlier build put beside the family cookie — follows the cookie a sibling
 * subdomain's sign-in left, which that sibling keeps fresh and clears when
 * it signs out. Nothing is copied into localStorage: a copy would outlive
 * the sign-out it came from.
 */
export function createBrowserTokenProvider(key: string = 'auth_token'): () => string | null {
  return () => {
    if (typeof window === 'undefined') return null;
    let local: string | null = null;
    let refreshToken: string | null = null;
    try {
      local = window.localStorage.getItem(key);
      refreshToken = window.localStorage.getItem('refresh_token');
    } catch {
      // Storage may be unavailable; the cookie fallback still works.
    }
    const cookieToken = getCookie(key);
    if (!cookieToken) return local;
    if (!local || !refreshToken) return cookieToken;
    return local;
  };
}
