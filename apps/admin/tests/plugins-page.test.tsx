// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import PluginsPage from '@/app/[locale]/(themed)/plugins/page';
import { merchant as en } from '../../../packages/shared/src/i18n/messages/en/merchant';

const mocks = vi.hoisted(() => ({ active: vi.fn(), removed: vi.fn(), catalog: vi.fn(), recovery: vi.fn() }));
vi.mock('shared/src/i18n/react', () => ({ useLocale: () => 'en', useT: () => (key: string) => key.split('.').slice(1).reduce<any>((value, part) => value?.[part], en) ?? key }));
vi.mock('@/lib/store', () => ({ useAuthStore: (select: (state: unknown) => unknown) => select({ user: { id: 'test-admin' } }) }));
vi.mock('@/lib/plugin-upload', () => ({ pluginUploadApi: { recovery: mocks.recovery } }));
vi.mock('@/components/extensions/PluginUpload', () => ({ PluginUpload: () => <button>Upload plugin</button> }));
vi.mock('@/lib/marketplace', () => ({ useMarketplaceStatus: () => ({ data: { configured: true, testSigningMode: false } }), useMarketplaceCatalog: mocks.catalog, useMarketplaceInstall: () => ({}) }));
vi.mock('@/lib/hooks/use-api', () => ({ useInstalledPlugins: (state: string) => state === 'removed' ? mocks.removed() : mocks.active(), useUninstallPlugin: () => ({}), useRestorePlugin: () => ({}), usePurgePlugin: () => ({}) }));

let root: Root, container: HTMLDivElement, client: QueryClient;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, '', '/en/plugins');
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mocks.active.mockReturnValue({ data: { items: [{ slug: 'builtin', name: 'Built-in fixture', version: '1.0.0', source: 'builtin', enabled: true }], total: 1 } });
  mocks.removed.mockReturnValue({ data: { items: [], total: 0 } }); mocks.catalog.mockReturnValue({ data: { items: [] } });
  mocks.recovery.mockResolvedValue({ items: [] });
});
afterEach(async () => { await act(async () => root.unmount()); client.clear(); container.remove(); localStorage.removeItem('admin:plugin-shortcuts:test-admin'); });
const mount = async () => { await act(async () => root.render(<QueryClientProvider client={client}><PluginsPage /></QueryClientProvider>)); };
it('shows counted underline tabs, responsive rows and no list enable controls or database check', async () => {
  await mount(); const tabs = Array.from(container.querySelectorAll('[role=tab]'));
  expect(tabs.map(tab => tab.textContent)).toEqual(['Installed1', 'Marketplace0', 'Removed0']);
  expect(container.querySelector('article')?.className).toContain('flex-wrap'); expect(container.querySelector('table')).toBeNull();
  expect(container.textContent).not.toContain(en.plugins.databaseAudit.title);
  expect(Array.from(container.getElementsByTagName('button')).some(button => button.textContent === 'Disable')).toBe(false);
});
it('keeps builtin uninstall disabled and explains the reason in the menu', async () => {
  await mount(); const button = container.querySelector('button[aria-haspopup=menu]')!;
  await act(async () => button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
  const item = document.querySelector('[role=menuitem]')!;
  expect(item.textContent).toBe('Built-in plugins cannot be uninstalled'); expect(item.getAttribute('aria-disabled')).toBe('true');
});
it.each(['FAILED', 'NEEDS_RECOVERY'])('uses the real %s operation state without claiming that a rolled-back failure paused the running plugin', async phase => {
  mocks.active.mockReturnValue({ data: { items: [{ slug: 'running-fixture', name: 'Running fixture', version: '1.0.0', source: 'local-zip', enabled: true }], total: 1 } });
  mocks.recovery.mockResolvedValue({ items: [{ slug: 'running-fixture', markerCount: 0, maintenanceRequired: false, operations: [{ operationId: 'operation', slug: 'running-fixture', version: '2.0.0', phase, committedPrefix: 0, retryAvailable: true, publicationWarning: false }] }] });
  await mount(); const row = Array.from(container.getElementsByTagName('article')).find(row => row.getAttribute('aria-label') === 'Running fixture')!;
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(container.querySelector('[role=alert]')?.textContent).toContain('running-fixture');
    expect(container.querySelector('[role=alert]')?.textContent).toContain(phase === 'FAILED' ? en.plugins.recovery.failed : en.plugins.recovery.needsRecovery);
    expect(row.textContent).toContain(phase === 'FAILED' ? 'Enabled' : 'Paused');
  });
});
it.each(['loading', 'error', 'empty'] as const)('renders an installed %s state', async state => {
  mocks.active.mockReturnValue(state === 'loading' ? { isLoading: true } : state === 'error' ? { error: new Error('Failed'), refetch: vi.fn() } : { data: { items: [], total: 0 } });
  await mount(); expect(container.textContent).toContain(state === 'loading' ? en.plugins.loading : state === 'error' ? en.plugins.failedToLoadDetails : 'No plugins yet');
});
it('restores the URL tab, switches tabs and leaves the counts based on real totals', async () => {
  window.history.replaceState(null, '', '/en/plugins?tab=removed'); await mount();
  expect(container.querySelector('[role=tab][aria-selected=true]')?.getAttribute('aria-label')).toBe('Removed');
  await act(async () => container.querySelector<HTMLButtonElement>('[role=tab][aria-label=Marketplace]')!.click());
  expect(window.location.search).toBe('?tab=market'); expect(container.textContent).toContain('No plugins yet');
});

const directory = [
  { name: 'Shipping rates', slug: 'zone-prices', category: 'shipping', enabled: true },
  { name: 'Invoices', slug: 'invoices', category: 'tax', enabled: false, configRequired: true, configReady: false },
  { name: 'Email', slug: 'mail', category: 'notification', enabled: false },
  { name: 'Payments', slug: 'checkout', category: 'payment', enabled: true },
].map(item => ({ ...item, source: 'builtin', version: '0.0.1' }));

function visibleNames() {
  return Array.from(container.querySelectorAll('article'), item => item.getAttribute('aria-label'));
}

async function clickButton(text: string) {
  const button = Array.from(document.querySelectorAll('button')).find(node => node.textContent === text);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it('combines category, status and slug search, and clears an empty result without changing totals', async () => {
  mocks.active.mockReturnValue({ data: { items: directory, total: directory.length } });
  await mount();
  await clickButton('Needs configuration only (1)');
  expect(visibleNames()).toEqual(['Invoices']);
  const category = container.querySelector<HTMLSelectElement>('select[aria-label="Type"]')!;
  await act(async () => {
    category.value = 'shipping';
    category.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(visibleNames()).toEqual([]);
  await clickButton('Clear filters');
  expect(visibleNames()).toHaveLength(4);
  const input = container.querySelector<HTMLInputElement>('input[type=search]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, ' ZONE-PRICES ');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(visibleNames()).toEqual(['Shipping rates']);
  expect(container.querySelector('[role=tab][aria-selected=true]')?.textContent).toEqual('Installed4');
});

it('limits shortcuts to three, persists edits and hides links for removed plugins', async () => {
  mocks.active.mockReturnValue({ data: { items: directory, total: directory.length } });
  await mount();
  const shortcuts = () => Array.from(container.querySelectorAll('[aria-label="Shortcuts"] a'), item => item.getAttribute('href'));
  await clickButton('Manage shortcuts');
  const choices = document.querySelectorAll<HTMLInputElement>('[role=dialog] input[type=checkbox]');
  expect(choices[3].disabled).toBe(true);
  await act(async () => choices[1].click());
  await act(async () => choices[3].click());
  await clickButton('Save shortcuts');
  expect(shortcuts()).toEqual(['/en/plugins/zone-prices', '/en/plugins/mail', '/en/plugins/checkout']);
  await act(async () => root.render(null));
  mocks.active.mockReturnValue({ data: { items: directory.slice(1), total: 3 } });
  await mount();
  expect(shortcuts()).toEqual(['/en/plugins/mail', '/en/plugins/checkout']);
});

it('sorts the market and filters by declared capabilities, with a fallback for missing metadata', async () => {
  window.history.replaceState(null, '', '/en/plugins?tab=market');
  mocks.catalog.mockReturnValue({ data: { items: [
    { name: 'A', slug: 'a', id: 'a', versions: [], installedVersion: '0.0.1' },
    { name: 'B', slug: 'b', id: 'b', versions: [], declaredCapabilities: ['shipping'] },
  ] } });
  await mount();
  expect(visibleNames()).toEqual(['B', 'A']);
  const sort = container.querySelector<HTMLSelectElement>('select[aria-label="Sort plugins"]')!;
  await act(async () => {
    sort.value = 'name';
    sort.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(visibleNames()).toEqual(['A', 'B']);
  await clickButton('Shipping');
  expect(visibleNames()).toEqual(['B']);
  await clickButton('Other');
  expect(visibleNames()).toEqual(['A']);
  expect(container.querySelector('article a')?.getAttribute('href')).toBe('/en/plugins/a');
});

it('uses a declared market capability for uncategorized installations and resets removed chips', async () => {
  window.history.replaceState(null, '', '/en/plugins?tab=market');
  const shipping = { name: 'Built-in fixture', slug: 'builtin', id: 'builtin', versions: [], installedVersion: '1.0.0', declaredCapabilities: ['shipping'] };
  const payment = { name: 'Payments', slug: 'pay', id: 'pay', versions: [], declaredCapabilities: ['payment'] };
  mocks.catalog.mockReturnValue({ data: { items: [shipping, payment] } });
  await mount();
  await clickButton('Shipping');
  expect(visibleNames()).toEqual(['Built-in fixture']);
  mocks.catalog.mockReturnValue({ data: { items: [payment] } });
  await mount();
  expect(visibleNames()).toEqual(['Payments']);
  expect(container.querySelector('button[aria-pressed=true]')?.textContent).toBe('All categories');
});

it('clears a vanished installed category without dropping status or reapplying it when the category returns', async () => {
  mocks.active.mockReturnValue({ data: { items: directory, total: directory.length } });
  await mount();
  const category = container.querySelector<HTMLSelectElement>('select[aria-label="Type"]')!;
  await act(async () => {
    category.value = 'shipping';
    category.dispatchEvent(new Event('change', { bubbles: true }));
  });
  expect(visibleNames()).toEqual(['Shipping rates']);
  await clickButton('Needs configuration only (1)');
  expect(visibleNames()).toEqual([]);
  expect(category.value).toBe('shipping');
  mocks.active.mockReturnValue({ data: { items: directory.slice(1), total: 3 } });
  await mount();
  expect(category.value).toBe('');
  expect(visibleNames()).toEqual(['Invoices']);
  mocks.active.mockReturnValue({ data: { items: directory, total: directory.length } });
  await mount();
  expect(visibleNames()).toEqual(['Invoices']);
});
