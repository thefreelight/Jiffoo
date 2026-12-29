export const GUEST_SESSION_COOKIE = 'jiffoo_guest_checkout';
export const GUEST_ACCESS_COOKIE = 'jiffoo_guest_order_access';

export function guestCookie(name: string, value: string | undefined) {
  return value && /^[A-Za-z0-9_-]{1,512}$/.test(value) ? `${name}=${value}` : '';
}

export function guestRecoveryFragment(hash: string): { token: string; orderId: string; purpose: 'RECOVER' | 'CLAIM' } | null {
  const fields = new URLSearchParams(hash.replace(/^#/, ''));
  const token = fields.get('token'), purpose = fields.get('purpose'), orderId = fields.get('orderId');
  return token && /^[A-Za-z0-9_-]{1,512}$/.test(token) && orderId && /^[A-Za-z0-9_-]{1,128}$/.test(orderId)
    && (purpose === 'RECOVER' || purpose === 'CLAIM') ? { token, purpose, orderId } : null;
}
