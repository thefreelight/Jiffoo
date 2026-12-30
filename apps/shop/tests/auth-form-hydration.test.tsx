// @vitest-environment jsdom
import { act } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { AuthForm } from '@/components/auth-form';
import { storefrontMessages } from '@/lib/storefront-messages';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/components/social-login', () => ({ SocialLogin: () => null }));

it('keeps the sign-in fields and submit button inert until login can handle input', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const form = <AuthForm mode="login" locale="en" labels={storefrontMessages('en').account} next="/en/cart" />;
  const container = document.createElement('div');
  document.body.append(container);
  let root: Root | undefined;
  try {
    container.innerHTML = renderToString(form);
    const controls = () => [...container.querySelectorAll('form input, form button[type=submit]')];
    expect(controls()).toHaveLength(3);
    expect(controls().every(control => control.matches(':disabled'))).toBe(true);
    expect(container.querySelector('form')?.getAttribute('aria-busy')).toBe('true');

    const onRecoverableError = vi.fn();
    await act(async () => { root = hydrateRoot(container, form, { onRecoverableError }); });
    expect(controls().every(control => control.matches(':enabled'))).toBe(true);
    expect(container.querySelector('form')?.getAttribute('aria-busy')).toBe('false');
    expect(onRecoverableError).not.toHaveBeenCalled();
  } finally {
    if (root) await act(async () => root?.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
