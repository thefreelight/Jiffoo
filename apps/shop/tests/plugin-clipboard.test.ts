// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginPageShell, type ShellSession } from '../../../packages/shared/src/plugin-pages/shell';
import { pluginPageLabels } from '../../../packages/shared/src/plugin-pages/labels';
import { CHANNEL, VERSION } from '../../../packages/plugin-bridge/src/protocol';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(['shop', 'admin'] as const)('%s allows only bounded, focused, user-triggered clipboard writes from the bound live frame', async surface => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const writeText = vi.fn().mockResolvedValue(undefined), activation = { isActive: false };
  vi.stubGlobal('navigator', { clipboard: { writeText }, userActivation: activation });
  const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const id = '12345678-1234-4123-8123-123456789abc';
  const identity = { id: 'customer', displayName: 'Buyer', email: 'buyer@example.test' };
  const session: ShellSession = { sessionId: id, frameUrl: `${location.origin}/api/v1/plugin-assets/installation/${'a'.repeat(64)}/index.html`,
    pluginToken: 'scoped-token', expiresAt: new Date(Date.now() + 120000).toISOString(), guestSecret: null,
    context: { customer: surface === 'shop' ? identity : null, admin: surface === 'admin' ? identity : null, page: { id: 'studio', path: '/studio' } } };
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(PluginPageShell, { slug: 'studio', pageId: 'studio', title: 'Studio', surface,
      locale: 'en', currency: 'USD', store: { id: 'system', name: 'Shop', url: '/' }, allowedPaths: [], labels: pluginPageLabels.en,
      transport: vi.fn().mockResolvedValue(session), navigate: vi.fn(), signIn: vi.fn(), checkout: vi.fn() })));
    const frame = container.querySelector('iframe')!; const source = frame.contentWindow!; const post = vi.spyOn(source, 'postMessage');
    await act(async () => { frame.dispatchEvent(new Event('load')); });
    const send = async (data: unknown) => act(async () => { window.dispatchEvent(new MessageEvent('message', { source, origin: 'null', data })); });
    await send({ channel: CHANNEL, version: VERSION, id: 'hello', type: 'bridge.hello', payload: { supportedVersions: [1] } });
    const welcome = post.mock.calls.find(([message]) => message.type === 'bridge.welcome')![0];
    expect(welcome.payload.context.capabilities).toContain('clipboard.write');
    let sequence = 0;
    const request = async (payload: unknown, nonce = welcome.nonce) => {
      const requestId = `copy-${++sequence}`;
      await send({ channel: CHANNEL, version: VERSION, id: requestId, type: 'clipboard.write', sessionId: id, nonce, payload });
      return post.mock.calls.find(([message]) => message.id === requestId)?.[0];
    };
    frame.focus();
    expect((await request({ text: 'background' })).error.code).toBe('FORBIDDEN');
    activation.isActive = true;
    hasFocus.mockReturnValue(false);
    expect((await request({ text: 'unfocused' })).error.code).toBe('FORBIDDEN');
    hasFocus.mockReturnValue(true);
    expect((await request({ text: 'x'.repeat(4097) })).error.code).toBe('VALIDATION_ERROR');
    expect((await request({ text: 'copy', read: true })).error.code).toBe('VALIDATION_ERROR');
    await request({ text: 'forged' }, 'wrong-binding');
    expect(writeText).not.toHaveBeenCalled();
    expect((await request({ text: 'https://shop.example/r/referrals/code' })).result).toEqual({ written: true });
    expect(writeText).toHaveBeenCalledExactlyOnceWith('https://shop.example/r/referrals/code');
    await request({ text: 'second' }); await request({ text: 'third' });
    expect((await request({ text: 'fourth' })).error.code).toBe('RATE_LIMITED');
    expect(writeText).toHaveBeenCalledTimes(3);
    await act(async () => { window.dispatchEvent(new Event('jiffoo:identity-changing')); });
    await request({ text: 'revoked' });
    expect(writeText).toHaveBeenCalledTimes(3);
  } finally { await act(async () => root.unmount()); container.remove(); }
});
