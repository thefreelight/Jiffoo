import type { startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { apiClient, unwrapApiResponse } from './api';

export type AdminPasskey = { id: string; createdAt: string };
type Transaction<T> = { transactionId: string; options: T };
type LoginOptions = Parameters<typeof startAuthentication>[0]['optionsJSON'];
type RegistrationOptions = Parameters<typeof startRegistration>[0]['optionsJSON'];

function request<T>(action: string, input: Record<string, unknown> = {}) {
  return apiClient.post<T>('/auth/passkeys/' + action, { ...input, surface: 'admin' }, {
    withCredentials: true,
    timeout: 20000,
  });
}

export function supportsPasskeys() {
  return window.isSecureContext === true && !!window.PublicKeyCredential && !!navigator.credentials;
}

export function passkeyError(error: unknown, fallback = 'passkeyFailed') {
  const failure = error as { code?: string; name?: string; cause?: { name?: string } } | null;
  switch (failure?.code) {
    case 'RATE_LIMITED': return 'rateLimited';
    case 'CUSTOMER_ACCOUNT_NOT_ADMIN': return 'customer';
    case 'ADMIN_ACCOUNT_REMOVED': return 'removed';
    case 'INVALID_PASSWORD': return 'passkeyPasswordError';
  }
  const name = failure?.cause?.name ?? failure?.name;
  if (name === 'AbortError' || name === 'NotAllowedError') return 'passkeyCancelled';
  if (name === 'InvalidStateError') return 'passkeyDuplicate';
  if (name === 'NotSupportedError') return 'passkeyUnsupported';
  return fallback;
}

export async function loginWithPasskey() {
  if (!supportsPasskeys()) throw new DOMException('', 'NotSupportedError');
  const [{ startAuthentication }, response] = await Promise.all([
    import('@simplewebauthn/browser'),
    request<Transaction<LoginOptions>>('login/options'),
  ]);
  const { transactionId, options } = unwrapApiResponse(response);
  const credential = await startAuthentication({ optionsJSON: options });
  return request<{ access_token: string; refresh_token?: string }>('login/verify', { transactionId, credential });
}

export async function listPasskeys() {
  const response = await request<{ passkeys: AdminPasskey[] }>('list');
  return unwrapApiResponse(response).passkeys;
}

export async function registerPasskey(password: string) {
  if (!supportsPasskeys()) throw new DOMException('', 'NotSupportedError');
  const [{ startRegistration }, response] = await Promise.all([
    import('@simplewebauthn/browser'),
    request<Transaction<RegistrationOptions>>('register/options', { password }),
  ]);
  const { transactionId, options } = unwrapApiResponse(response);
  const credential = await startRegistration({ optionsJSON: options });
  unwrapApiResponse(await request('register/verify', { transactionId, credential }));
}

export async function removePasskey(id: string, password: string) {
  unwrapApiResponse(await request('remove', { id, password }));
}
