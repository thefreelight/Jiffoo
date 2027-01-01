import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PasskeyControls, passkeyLogin } from 'shared/api/passkeys';

const authenticator = vi.hoisted(() => ({
  startAuthentication: vi.fn(),
  startRegistration: vi.fn(),
}));
vi.mock('@simplewebauthn/browser', () => authenticator);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
describe('Passkey controls in both browser surfaces', () => {
  for (const surface of ['admin', 'shop'] as const) {
    it(
      surface +
        ' requires a configured provider and keeps the browser assertion separate from the password',
      async () => {
        vi.stubGlobal('isSecureContext', true);
        vi.stubGlobal('PublicKeyCredential', class {});
        Object.defineProperty(navigator, 'credentials', {
          value: {},
          configurable: true,
        });
        const prefix =
          surface === 'admin' ? '/admin/auth/passkeys/' : '/auth/passkeys/';
        const post = vi
          .fn()
          .mockResolvedValueOnce({ success: true, data: { enabled: true } })
          .mockResolvedValueOnce({
            success: true,
            data: { options: { challenge: 'test' }, transactionId: 'id' },
          })
          .mockResolvedValueOnce({
            success: true,
            data: { access_token: 'access', refresh_token: 'refresh' },
          });
        const client = { post };
        authenticator.startAuthentication.mockResolvedValue({
          id: 'assertion',
        });
        render(
          <PasskeyControls
            client={client}
            locale="en"
            surface={surface}
            onLogin={async () => {
              await passkeyLogin(client, surface);
            }}
          />
        );
        fireEvent.click(await screen.findByText('Sign in with a passkey'));
        await waitFor(() =>
          expect(post).toHaveBeenCalledWith(prefix + 'login/verify', {
            surface,
            transactionId: 'id',
            credential: { id: 'assertion' },
          })
        );
        expect(authenticator.startAuthentication).toHaveBeenCalledWith({
          optionsJSON: { challenge: 'test' },
        });
        expect(post).toHaveBeenCalledWith(prefix + 'status', { surface });
        expect(post).toHaveBeenCalledWith(prefix + 'login/options', {
          surface,
        });
      }
    );
  }
  it('keeps unsupported deployments on existing sign-in', () => {
    vi.stubGlobal('isSecureContext', false);
    const post = vi.fn();
    render(
      <PasskeyControls
        client={{ post }}
        locale="en"
        surface="shop"
        onLogin={vi.fn()}
      />
    );
    expect(screen.queryByText('Sign in with a passkey')).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
});
