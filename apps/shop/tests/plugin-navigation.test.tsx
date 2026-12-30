// @vitest-environment jsdom
import { act, StrictMode, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginNavigation } from '../components/plugin-navigation';

vi.mock('next/link', () => ({ default: 'a' }));
const transport = vi.fn();
let root: Root | undefined;
let container: HTMLDivElement;
const declarations = [{ slug: 'referrals', pages: [{ id: 'account', path: '/account', requiresLogin: true,
  placements: ['account-menu'], title: { en: 'Partner account', 'zh-Hans': '推广账户', 'zh-Hant': '推廣帳戶' } }] }];
const response = (data: unknown) => Response.json({ success: true, data });
async function render(view: ReactNode = <PluginNavigation locale="en" placement="account-menu" />) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); vi.stubGlobal('fetch', transport);
  container = document.createElement('div'); root = createRoot(container);
  await act(async () => root!.render(view));
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; transport.mockReset(); vi.unstubAllGlobals(); });

it('includes same-origin credentials so Core-authorized account pages become visible', async () => {
  transport.mockResolvedValue(response(declarations));
  await render();
  expect(transport).toHaveBeenCalledWith('/bff/plugin-pages', expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }));
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/en/apps/referrals/account');
  expect(container.textContent).toContain('Partner account');
});

it('keeps anonymous server-filtered navigation empty and clears private pages on an unauthorized refresh', async () => {
  transport.mockResolvedValueOnce(response([])).mockResolvedValueOnce(response(declarations)).mockResolvedValueOnce(new Response(null, { status: 401 }));
  await render();
  expect(container.querySelector('nav')).toBeNull();
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(container.textContent).toContain('Partner account');
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(container.querySelector('nav')).toBeNull();
});

it('does not restore an old authenticated response after a newer anonymous refresh', async () => {
  let resolveOld!: (value: Response) => void;
  transport.mockImplementationOnce(() => new Promise<Response>(resolve => { resolveOld = resolve; })).mockResolvedValueOnce(response([]));
  await render();
  await act(async () => window.dispatchEvent(new Event('focus')));
  await act(async () => resolveOld(response(declarations)));
  expect(container.querySelector('nav')).toBeNull();
});

it('reads once for distinct placements under StrictMode and once on focus', async () => {
  const alongside = {
    ...declarations[0].pages[0],
    id: 'help', path: '/help', placements: ['footer'], requiresLogin: false,
    title: { en: 'Partner help', 'zh-Hans': '推广帮助', 'zh-Hant': '推廣幫助' },
  };
  transport.mockResolvedValueOnce(response([{ ...declarations[0], pages: [...declarations[0].pages, alongside] }]))
    .mockResolvedValueOnce(response(declarations));
  await render(<StrictMode>
    <PluginNavigation locale="en" placement="account-menu" />
    <PluginNavigation locale="en" placement="footer" />
  </StrictMode>);
  expect(transport).toHaveBeenCalledTimes(1);
  expect(Array.from(container.querySelectorAll('a'), a => a.textContent)).toEqual(['Partner account', 'Partner help']);

  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(transport).toHaveBeenCalledTimes(2);
  expect(Array.from(container.querySelectorAll('a'), a => a.textContent)).toEqual(['Partner account']);
});

it('clears visible links and discards an unfinished read when the identity changes', async () => {
  let resolveOld!: (value: Response) => void;
  transport.mockResolvedValueOnce(response(declarations))
    .mockImplementationOnce(() => new Promise<Response>(resolve => { resolveOld = resolve; }))
    .mockResolvedValueOnce(response([]));
  await render();
  expect(container.textContent).toContain('Partner account');
  await act(async () => window.dispatchEvent(new Event('focus')));
  const signal: AbortSignal = transport.mock.calls[1][1].signal;
  await act(async () => window.dispatchEvent(new Event('jiffoo:identity-changing')));
  expect(signal.aborted).toBe(true);
  expect(container.querySelector('nav')).toBeNull();
  await act(async () => resolveOld(response(declarations)));
  expect(container.querySelector('nav')).toBeNull();
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(transport).toHaveBeenCalledTimes(3);
  expect(container.querySelector('nav')).toBeNull();
});
