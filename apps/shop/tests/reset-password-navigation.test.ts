// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { AuthForm } from '../components/auth-form';
import { storefront } from '../../../packages/shared/src/i18n/messages/en/storefront';

const state = vi.hoisted(() => ({ fetch: vi.fn(), reset: vi.fn(), submit: undefined as undefined | ((data: Record<string, string>) => Promise<void>) }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({ default: 'a' }));
vi.mock('../lib/client-availability', () => ({ availabilityFetch: state.fetch, useShopAvailability: () => ({ blocked: false, message: '', clear: vi.fn(), capture: () => false }) }));
vi.mock('react-hook-form', () => ({ useForm: () => ({ register: () => ({}), formState: { errors: {} }, reset: state.reset, setError: vi.fn(), handleSubmit: (submit: typeof state.submit) => { state.submit = submit; return vi.fn(); } }) }));

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each(['en', 'zh-Hans', 'zh-Hant'] as const)('clears a successful reset and replaces the token page with the %s login page', async locale => {
  const replace = vi.fn();
  vi.stubGlobal('window', Object.defineProperty(Object.create(window), 'location', { value: { replace } }));
  state.fetch.mockResolvedValue(Response.json({ success: true }));
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(AuthForm, { mode: 'reset-password', locale, labels: storefront.account, next: `/${locale}`, token: 'one-use-token' })));
    await act(async () => state.submit!({ newPassword: 'new-password', confirmPassword: 'new-password' }));
    expect(state.fetch).toHaveBeenCalledWith('/bff/auth/reset-password', expect.objectContaining({ body: JSON.stringify({ token: 'one-use-token', newPassword: 'new-password' }) }));
    expect(state.reset).toHaveBeenCalledOnce();
    expect(replace).toHaveBeenCalledWith(`/${locale}/login`);
  } finally { await act(async () => root.unmount()); }
});

it('keeps a rejected reset on the form and displays its error', async () => {
  const replace = vi.fn();
  vi.stubGlobal('window', Object.defineProperty(Object.create(window), 'location', { value: { replace } }));
  state.fetch.mockResolvedValue(Response.json({ success: false, error: { code: 'INVALID_RESET_TOKEN' } }, { status: 400 }));
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(AuthForm, { mode: 'reset-password', locale: 'en', labels: storefront.account, next: '/en', token: 'expired-token' })));
    await act(async () => state.submit!({ newPassword: 'new-password', confirmPassword: 'new-password' }));
    expect(state.reset).not.toHaveBeenCalled();
    expect(replace).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')?.textContent).toBeTruthy();
  } finally { await act(async () => root.unmount()); }
});
