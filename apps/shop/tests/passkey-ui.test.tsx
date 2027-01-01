// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const browser = vi.hoisted(() => ({ startAuthentication: vi.fn(), startRegistration: vi.fn() }));
const send = vi.hoisted(() => vi.fn());
vi.mock('@simplewebauthn/browser', () => browser);
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('../components/social-login', () => ({ SocialLogin: () => null }));
vi.mock('../lib/client-availability', () => ({
  availabilityFetch: send,
  useShopAvailability: () => ({ blocked: false, message: '', clear: vi.fn(), capture: () => false }),
}));

import { AuthForm } from '../components/auth-form';
import { PasskeySettings } from '../components/passkey-settings';
import { loginWithPasskey, registerPasskey, removePasskey } from '../lib/passkeys';
import { storefrontMessages } from '../lib/storefront-messages';

function enableWebAuthn() {
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('PublicKeyCredential', class {});
  vi.stubGlobal('navigator', { credentials: {} });
}
const ok = (data: unknown) => ({ ok: true, json: async () => ({ success: true, data }) });

afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

describe('Storefront passkeys', () => {
  it.each(['en', 'zh-Hans', 'zh-Hant'] as const)('keeps password login and localizes Bitwarden setup in %s', locale => {
    const labels = storefrontMessages(locale);
    const html = renderToStaticMarkup(<AuthForm mode="login" locale={locale} labels={labels.account} next="/en/cart" />);
    expect(html).toContain(labels.passkeys.login);
    expect(html).toContain('type="password"');
    const settings = renderToStaticMarkup(<PasskeySettings locale={locale} />);
    expect(settings).toContain(labels.passkeys.title);
    expect(settings).toContain('Bitwarden');
    expect(send).not.toHaveBeenCalled();
  });

  it('passes options to the browser and returns its assertion with the matching transaction only', async () => {
    enableWebAuthn();
    const options = { challenge: 'challenge' };
    const credential = { id: 'credential' };
    send.mockResolvedValueOnce(ok({ transactionId: 'tx', options })).mockResolvedValueOnce(ok({}));
    browser.startAuthentication.mockResolvedValueOnce(credential);
    await loginWithPasskey();
    expect(browser.startAuthentication).toHaveBeenCalledWith({ optionsJSON: options });
    expect(send.mock.calls.map(([path]) => path)).toEqual(['/bff/auth/passkeys/login/options', '/bff/auth/passkeys/login/verify']);
    expect(JSON.parse(send.mock.calls[1][1].body)).toEqual({ surface: 'shop', transactionId: 'tx', credential });
  });

  it('requires the current password only for requesting registration and for removal', async () => {
    enableWebAuthn();
    const options = { challenge: 'challenge' };
    send.mockResolvedValueOnce(ok({ transactionId: 'tx', options })).mockResolvedValueOnce(ok({})).mockResolvedValueOnce(ok({}));
    browser.startRegistration.mockResolvedValueOnce({ id: 'new' });
    await registerPasskey('password');
    await removePasskey('new', 'password');
    expect(browser.startRegistration).toHaveBeenCalledWith({ optionsJSON: options });
    expect(send.mock.calls.map(([path, init]) => [path, JSON.parse(init.body)])).toEqual([
      ['/bff/auth/passkeys/register/options', { surface: 'shop', password: 'password' }],
      ['/bff/auth/passkeys/register/verify', { surface: 'shop', transactionId: 'tx', credential: { id: 'new' } }],
      ['/bff/auth/passkeys/remove', { surface: 'shop', id: 'new', password: 'password' }],
    ]);
  });

  it('recovers password login without sending an assertion when WebAuthn is unavailable', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('isSecureContext', false);
    const labels = storefrontMessages('en');
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(async () => root.render(<AuthForm mode="login" locale="en" labels={labels.account} next="/en/cart" />));
      const button = [...container.querySelectorAll('button')].find(item => item.textContent === labels.passkeys.login);
      expect(button).toBeDefined();
      await act(async () => button!.click());
      expect(container.textContent).toContain(labels.passkeys.unsupported);
      expect(container.querySelector('input[type=password]')?.matches(':enabled')).toBe(true);
      expect(send).not.toHaveBeenCalled();
    } finally { await act(async () => root.unmount()); }
  });
});
