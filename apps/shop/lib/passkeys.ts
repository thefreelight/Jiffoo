'use client';

import { availabilityFetch } from './client-availability';

export type ShopPasskey = { id: string; createdAt: string };
type Options<T> = { options: T; transactionId: string };
type Endpoint = 'login/options' | 'login/verify' | 'register/options' | 'register/verify' | 'list' | 'remove';

async function post<T>(path: Endpoint, payload: Record<string, unknown> = {}): Promise<T> {
  const response = await availabilityFetch(`/bff/auth/passkeys/${path}`, {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, surface: 'shop' }),
  });
  const result = await response.json() as { success: boolean; data: T; error?: { code?: string } };
  if (!response.ok || result.success !== true) throw new Error(result.error?.code || 'PASSKEY_FAILED');
  return result.data;
}

function checkBrowser() {
  if (!window.isSecureContext || !window.PublicKeyCredential || !navigator.credentials) throw new Error('PASSKEY_UNSUPPORTED');
}

export async function loginWithPasskey(): Promise<void> {
  checkBrowser();
  const { startAuthentication } = await import('@simplewebauthn/browser');
  const { options, transactionId } = await post<Options<Parameters<typeof startAuthentication>[0]['optionsJSON']>>('login/options');
  const credential = await startAuthentication({ optionsJSON: options });
  await post('login/verify', { transactionId, credential });
}

export async function registerPasskey(password: string): Promise<void> {
  checkBrowser();
  const { startRegistration } = await import('@simplewebauthn/browser');
  const { options, transactionId } = await post<Options<Parameters<typeof startRegistration>[0]['optionsJSON']>>('register/options', { password });
  const credential = await startRegistration({ optionsJSON: options });
  await post('register/verify', { transactionId, credential });
}

export async function listPasskeys(): Promise<ShopPasskey[]> {
  const { passkeys } = await post<{ passkeys: ShopPasskey[] }>('list');
  return passkeys;
}

export function removePasskey(id: string, password: string) {
  return post('remove', { id, password });
}
