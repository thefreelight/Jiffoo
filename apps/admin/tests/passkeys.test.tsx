// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ProfileSecurityCard } from '../components/profile/ProfileSecurityCard';
import { LoginModal } from '../components/auth/login-modal';
import { useAuthStore } from '../lib/store';
import { loginWithPasskey, registerPasskey, removePasskey } from '../lib/passkeys';
import { adminAuthMessages } from 'shared/src/i18n/messages/admin-auth';

const mocks = vi.hoisted(() => ({
  post: vi.fn(), setToken: vi.fn(), setRefreshToken: vi.fn(), me: vi.fn(),
  startRegistration: vi.fn(), startAuthentication: vi.fn(),
}));
vi.mock('@simplewebauthn/browser', () => ({
  startAuthentication: mocks.startAuthentication,
  startRegistration: mocks.startRegistration,
}));
vi.mock('../lib/api', () => ({
  apiClient: { post: mocks.post, setToken: mocks.setToken, setRefreshToken: mocks.setRefreshToken },
  authApi: { me: mocks.me }, dashboardApi: {},
  unwrapApiResponse: (response: { success: boolean; data?: unknown; error?: unknown }) => {
    if (!response.success) throw response.error;
    return response.data;
  },
}));
vi.mock('shared/src/i18n/react', () => ({
  useLocale: () => 'en',
  useT: () => (key: string) => adminAuthMessages.en[key.replace('merchant.authFlow.', '') as keyof typeof adminAuthMessages.en] ?? key,
}));

const entry = { id: 'credential-abc123', createdAt: '2027-01-01T10:00:00Z' };
const tx = { options: { challenge: 'demo' }, transactionId: 'transaction' };
const ok = (data: unknown) => ({ success: true, data });
const credentialsDescriptor = Object.getOwnPropertyDescriptor(navigator, 'credentials');
const button = (label: string) => [...document.querySelectorAll('button')].find(item => item.textContent === label)!;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', class {});
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: {} });
  useAuthStore.setState({ isLoading: false, isAuthenticated: false, user: null });
});
afterEach(() => {
  if (credentialsDescriptor) Object.defineProperty(navigator, 'credentials', credentialsDescriptor);
  else Reflect.deleteProperty(navigator, 'credentials');
  localStorage.removeItem('auth_status');
  vi.unstubAllGlobals();
});

it('opens the browser on demand and restores the same session and profile as password login', async () => {
  const credential = { id: entry.id, response: { signature: 'assertion' } };
  mocks.startAuthentication.mockResolvedValue(credential);
  mocks.post.mockResolvedValueOnce(ok(tx)).mockResolvedValueOnce(ok({ access_token: 'access', refresh_token: 'refresh' }));
  mocks.me.mockResolvedValue(ok({ id: 'owner', role: 'ADMIN' }));
  const close = vi.fn(), success = vi.fn();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<LoginModal isOpen onClose={close} onSuccess={success} />));
    expect(mocks.post).not.toHaveBeenCalled();
    await act(async () => { button('Use a passkey').click(); await vi.dynamicImportSettled(); });
    expect(mocks.startAuthentication).toHaveBeenCalledWith({ optionsJSON: tx.options });
    expect(mocks.post.mock.calls.map(call => call.slice(0, 2))).toEqual([
      ['/auth/passkeys/login/options', { surface: 'admin' }],
      ['/auth/passkeys/login/verify', { surface: 'admin', transactionId: tx.transactionId, credential }],
    ]);
    expect(mocks.setToken).toHaveBeenCalledWith('access');
    expect(mocks.setRefreshToken).toHaveBeenCalledWith('refresh');
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, user: { id: 'owner', role: 'ADMIN' } });
    expect(close).toHaveBeenCalledOnce();
    expect(success).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('does not start a ceremony without a secure context or verify a cancelled prompt', async () => {
  vi.stubGlobal('isSecureContext', false);
  await expect(loginWithPasskey()).rejects.toMatchObject({ name: 'NotSupportedError' });
  await expect(registerPasskey('current')).rejects.toMatchObject({ name: 'NotSupportedError' });
  expect(mocks.post).not.toHaveBeenCalled();
  vi.stubGlobal('isSecureContext', true);
  mocks.post.mockResolvedValueOnce(ok(tx));
  mocks.startAuthentication.mockRejectedValueOnce(new DOMException('', 'NotAllowedError'));
  await expect(useAuthStore.getState().login({ passkey: true })).rejects.toMatchObject({ name: 'NotAllowedError' });
  expect(mocks.post).toHaveBeenCalledOnce();
  expect(mocks.setToken).not.toHaveBeenCalled();
  expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: false, isLoading: false });
});

it('never starts registration after a rejected password, and requires reauthentication on removal', async () => {
  mocks.post.mockResolvedValue({ success: false, error: { code: 'INVALID_PASSWORD' } });
  await expect(registerPasskey('wrong')).rejects.toMatchObject({ code: 'INVALID_PASSWORD' });
  expect(mocks.startRegistration).not.toHaveBeenCalled();
  await expect(removePasskey(entry.id, 'wrong')).rejects.toMatchObject({ code: 'INVALID_PASSWORD' });
  expect(mocks.post).toHaveBeenCalledTimes(2);
});

it('lists, adds and removes admin passkeys in the profile security dialog', async () => {
  const credential = { id: entry.id, response: { attestationObject: 'attestation' } };
  mocks.startRegistration.mockResolvedValueOnce(credential);
  mocks.post.mockResolvedValueOnce(ok({ passkeys: [] })).mockResolvedValueOnce(ok(tx))
    .mockResolvedValueOnce(ok({})).mockResolvedValueOnce(ok({ passkeys: [entry] }))
    .mockResolvedValueOnce(ok({})).mockResolvedValueOnce(ok({ passkeys: [] }));
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const click = async (label: string) => act(async () => { button(label).click(); });
  const confirm = async (label: string) => {
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="password"]')!;
    input.value = 'current';
    await act(async () => { button(label).click(); await vi.dynamicImportSettled(); });
    expect(input.value).toBe('');
  };
  try {
    await act(async () => root.render(<ProfileSecurityCard initialEmail="admin@example.test" isProfileLoading={false}
      isUpdatingEmail={false} isChangingPassword={false} onChangePassword={vi.fn()} onUpdateEmail={vi.fn()} />));
    expect(mocks.post).not.toHaveBeenCalled();
    await click('Manage passkeys');
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Bitwarden');
    expect(document.body.textContent).toContain('No passkeys yet.');
    await click('Add passkey');
    await confirm('Add passkey');
    expect(document.body.textContent).toContain('Passkey added.');
    expect(document.body.textContent).toContain('abc123');
    expect(mocks.startRegistration).toHaveBeenCalledWith({ optionsJSON: tx.options });
    await click('Remove passkey');
    expect(mocks.post).toHaveBeenCalledTimes(4);
    await confirm('Remove passkey');
    expect(document.body.textContent).toContain('Passkey removed.');
    expect(document.body.textContent).toContain('No passkeys yet.');
    const list = ['/auth/passkeys/list', { surface: 'admin' }];
    expect(mocks.post.mock.calls.map(call => call.slice(0, 2))).toEqual([
      list, ['/auth/passkeys/register/options', { surface: 'admin', password: 'current' }],
      ['/auth/passkeys/register/verify', { surface: 'admin', transactionId: tx.transactionId, credential }],
      list, ['/auth/passkeys/remove', { surface: 'admin', id: entry.id, password: 'current' }], list,
    ]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
