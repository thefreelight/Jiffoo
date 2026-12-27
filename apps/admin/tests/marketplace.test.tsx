// @vitest-environment jsdom
import { ApiErrorCodes } from 'shared';
import { act, type PropsWithChildren } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { merchant as en } from '../../../packages/shared/src/i18n/messages/en/merchant';
import { merchant as hans } from '../../../packages/shared/src/i18n/messages/zh-Hans/merchant';
import { merchant as hant } from '../../../packages/shared/src/i18n/messages/zh-Hant/merchant';
import { PluginsManager } from '@/components/extensions/PluginsManager';
import { PluginTrustLabel } from '@/components/extensions/PluginTrust';
import { AdminShell } from '@/components/layout/admin-shell';
import { marketplaceApi, marketplaceErrorKey } from '@/lib/marketplace';
import { apiClient } from '@/lib/api';

const mocks = vi.hoisted(() => ({
  status: vi.fn(), catalog: vi.fn(), install: vi.fn(), installed: vi.fn(), pathname: '/en/plugins',
}));
const translate = (key: string) => ({ 'common.actions.cancel': 'Cancel', 'common.actions.close': 'Close', 'common.actions.retry': 'Retry', 'common.actions.reset': 'Reset', 'common.empty.noResults': 'No results found' }[key] ?? key.split('.').slice(1).reduce<any>((value, part) => value?.[part], en) ?? key);
vi.mock('shared/src/i18n/react', () => ({ useLocale: () => 'en', useT: () => translate }));
vi.mock('next/navigation', () => ({ usePathname: () => mocks.pathname }));
vi.mock('next/link', () => ({ default: ({ children, ...props }: PropsWithChildren<{ href: string }>) => <a {...props}>{children}</a> }));
vi.mock('@/components/auth/ProtectedRoute', () => ({ default: ({ children }: PropsWithChildren) => <>{children}</> }));
vi.mock('@/components/layout/admin-navigation', () => ({ AdminNavigation: () => null }));
vi.mock('@/components/extensions/PluginUpload', () => ({ PluginUpload: () => null, PluginInstallPreview: () => <p>Preview</p> }));
vi.mock('@/lib/hooks/use-api', () => ({ useInstalledPlugins: mocks.installed }));
vi.mock('@/lib/api', async (original) => ({ ...await original<typeof import('@/lib/api')>(), apiClient: { get: vi.fn(), post: vi.fn() } }));
vi.mock('@/lib/marketplace', async (original) => ({
  ...await original<typeof import('@/lib/marketplace')>(),
  useMarketplaceStatus: mocks.status, useMarketplaceCatalog: mocks.catalog, useMarketplaceInstall: mocks.install,
}));

const fixture = (installedVersion: string | null = null) => ({
  id: 'market-plugin', slug: 'market-plugin', name: 'Market plugin', description: 'Signed package', publisherId: 'publisher',
  declaredCapabilities: ['shipping'], installedVersion, updateAvailable: installedVersion === '1.0.0',
  versions: [{ version: '1.0.0', minApiVersion: 'v1', compatible: true }, { version: '2.0.0', minApiVersion: 'v1', compatible: true }],
});

describe('Admin marketplace and protected test signing banner', () => {
  let root: Root;
  let container: HTMLDivElement;
  let mutateAsync: ReturnType<typeof vi.fn>;
  let queryClient: QueryClient;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    vi.spyOn(marketplaceApi, 'preview').mockImplementation(async (id, version) => ({ package: { slug: id, name: 'Market plugin', version, hash: 'hash', trust: 'signed', declaredCapabilities: ['shipping'], publisher: { publisherId: 'publisher', publisherName: 'Publisher', signingRoot: 'test' } }, current: { version: null, hash: null, state: 'not-installed' }, operation: 'install', compatibility: { compatible: true }, requiresUnsignedConfirmation: false, expiresAt: '2030-01-01T00:00:00Z', previewToken: 'preview-token', migrationPlan: { schemaName: 'plugin_market_plugin', provisionNamespace: true, changesDatabase: true, applied: [], pending: [] } }));
    vi.mocked(apiClient.get).mockImplementation(async url => url === '/extensions/plugin/recovery' ? { success: true, data: { items: [] } } : { success: true, data: { operationId: 'op-fixture', slug: 'market-plugin', version: '2.0.0', phase: 'SUCCESS', terminal: true, committedPrefix: 0, recoveryState: 'NONE', errorCode: null, result: { slug: 'market-plugin', version: '2.0.0', warnings: [] } } });
    window.history.replaceState(null, '', '/en/plugins');
    mocks.pathname = '/en/plugins';
    mocks.status.mockReset().mockReturnValue({ data: { configured: true, testSigningMode: true }, isLoading: false });
    mocks.catalog.mockReturnValue({ data: { items: [fixture()] }, isLoading: false });
    mocks.installed.mockReturnValue({ data: { items: [] } });
    mutateAsync = vi.fn().mockResolvedValue({ slug: 'market-plugin', version: '1.0.0' });
    mocks.install.mockReturnValue({ mutateAsync, isPending: false });
  });
  afterEach(async () => { await act(async () => root.unmount()); queryClient.clear(); container.remove(); vi.restoreAllMocks(); });
  const render = async (node = <PluginsManager />) => { await act(async () => root.render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>)); };
  const button = (name: string) => Array.from(document.getElementsByTagName('button')).find((button) => (button.getAttribute('aria-label') ?? button.textContent) === name)!;
  const waitForUI = async (assertion: () => void) => { await vi.waitFor(async () => { await act(async () => {}); assertion(); }); };
  const click = async (name: string) => {
    await act(async () => button(name).click());
    if (name === 'Install' || name === 'Update') await waitForUI(() => expect(button('Confirm installation')?.disabled).toBe(false));
  };
  const open = async () => { await render(); await click('Marketplace'); };

  it('filters by localized capability and publisher, then resets both filters without starting an install', async () => {
    mocks.catalog.mockReturnValue({ data: { items: [
      fixture(),
      { ...fixture(), id: 'other', name: 'Other', publisherId: 'Second Studio', declaredCapabilities: ['payment'] },
      { ...fixture(), id: 'unknown', name: 'Unknown', declaredCapabilities: ['unknown'] },
    ] } });
    await open();
    const articles = () => Array.from(container.querySelectorAll('article'), card => card.getAttribute('aria-label'));
    expect(articles()).toEqual(['Market plugin', 'Other', 'Unknown']);
    expect(container.querySelector('article[aria-label="Unknown"] header svg')).toBeTruthy();
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    const search = async (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await search(' shipping ');
    expect(articles()).toEqual(['Market plugin']);
    await search('SECOND');
    expect(articles()).toEqual(['Other']);
    const select = container.querySelector('select')!;
    await act(async () => {
      select.value = 'shipping';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(articles()).toEqual([]);
    expect(container.textContent).toContain('No results found');
    await click('Reset');
    expect(articles()).toEqual(['Market plugin', 'Other', 'Unknown']);
    expect(marketplaceApi.preview).not.toHaveBeenCalled();
  });

  it.each(['not configured', 'empty', 'load error'] as const)('B renders the %s marketplace state', async (state) => {
    if (state === 'not configured') mocks.status.mockReturnValue({ data: { configured: false, testSigningMode: false } });
    if (state === 'empty') mocks.catalog.mockReturnValue({ data: { items: [] } });
    if (state === 'load error') mocks.catalog.mockReturnValue({ error: new Error('Upstream failed') });
    await open();
    expect(container.textContent).toContain(state === 'not configured' ? en.plugins.marketplace.notConfigured : state === 'empty' ? 'No plugins yet' : en.plugins.marketplace.loadError);
    if (state === 'not configured') expect(mocks.catalog).toHaveBeenLastCalledWith(false);
  });

  it('shows honest trust and disables an incompatible latest version with its reason', async () => {
    const value = fixture(); value.versions = [{ version: '3.0.0', minApiVersion: 'v99', compatible: false }];
    mocks.catalog.mockReturnValue({ data: { items: [value] } });
    await open(); expect(container.textContent).toContain('Verified at install'); expect(container.textContent).toContain('Requires a newer Core version (v99)');
    expect(button('Incompatible version').disabled).toBe(true); expect(mutateAsync).not.toHaveBeenCalled();
  });

  it('shows the installed latest version without an install action', async () => {
    mocks.catalog.mockReturnValue({ data: { items: [fixture('2.0.0')] } });
    await open(); expect(container.querySelector<HTMLButtonElement>('article button')?.disabled).toBe(true);
  });

  it.each([null, '1.0.0'])('offers the highest compatible release when the latest requires a newer Core (installed: %s)', async (installedVersion) => {
    const value = fixture(installedVersion);
    value.versions.push({ version: '3.0.0', minApiVersion: 'v99', compatible: false });
    mocks.catalog.mockReturnValue({ data: { items: [value] } });
    await open();
    expect(container.textContent).toContain('Requires a newer Core version (v99)');
    await click(installedVersion ? 'Update 2.0.0' : 'Install 2.0.0');
    await waitForUI(() => expect(button('Confirm installation')?.disabled).toBe(false));
    expect(marketplaceApi.preview).toHaveBeenCalledExactlyOnceWith('market-plugin', '2.0.0');
    await click('Confirm installation');
    await waitForUI(() => expect(mutateAsync).toHaveBeenCalledWith(expect.objectContaining({ version: '2.0.0', previewToken: 'preview-token' })));
  });

  it.each(['1.0.0', '3.0.0'])('does not offer a market action when the catalog reports no eligible update (installed: %s)', async (installedVersion) => {
    mocks.catalog.mockReturnValue({ data: { items: [{ ...fixture(installedVersion), updateAvailable: false }] } });
    await open();
    expect(container.querySelector<HTMLButtonElement>('article button')?.disabled).toBe(true);
    expect(marketplaceApi.preview).not.toHaveBeenCalled();
  });

  it('previews the latest version before submitting identity and migration confirmation', async () => {
    await open(); await click('Install'); expect(mutateAsync).not.toHaveBeenCalled(); await click('Confirm installation');
    await waitForUI(() => expect(document.querySelector('[role=dialog]')).toBeNull());
    expect(mutateAsync.mock.calls).toEqual([[{ pluginId: 'market-plugin', version: '2.0.0', previewToken: 'preview-token', confirmMigrations: true, progress: expect.any(Function) }]]);
  });
  it('renders marketplace loading without inventing entries', async () => {
    mocks.catalog.mockReturnValue({ isLoading: true }); await open();
    expect(container.textContent).toContain(en.plugins.marketplace.loading); expect(container.getElementsByTagName('article')).toHaveLength(0);
  });
  it('locks a pending marketplace install and prevents duplicate confirmation', async () => {
    let release!: () => void; mutateAsync.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
    await open(); await click('Install'); const confirm = button('Confirm installation');
    await act(async () => { confirm.click(); confirm.click(); }); expect(mutateAsync).toHaveBeenCalledTimes(1);
    expect(button('Confirm installation').disabled).toBe(true); expect(button('Cancel').disabled).toBe(true);
    await act(async () => release());
    await waitForUI(() => expect(document.querySelector('[role=dialog]')).toBeNull());
  });

  it('previews an update and sends its bound token', async () => {
    mocks.catalog.mockReturnValue({ data: { items: [fixture('1.0.0')] } });
    await open(); await click('Update'); await click('Confirm installation');
    await waitForUI(() => expect(document.querySelector('[role=dialog]')).toBeNull());
    expect(mutateAsync.mock.calls).toEqual([[{ pluginId: 'market-plugin', version: '2.0.0', previewToken: 'preview-token', confirmMigrations: true, progress: expect.any(Function) }]]);
  });

  it('D marketplace API submits the bound plan and reads the terminal operation result', async () => {
    const post = vi.spyOn(apiClient, 'post').mockResolvedValue({ success: true, data: { operationId: 'op-fixture' } });
    const result = await marketplaceApi.install('market-plugin', '2.0.0', 'preview-token', true);
    expect(post).toHaveBeenCalledExactlyOnceWith('/extensions/marketplace/install', { pluginId: 'market-plugin', version: '2.0.0', previewToken: 'preview-token', confirmMigrations: true }, { transformResponse: [expect.any(Function)] });
    expect(apiClient.get).toHaveBeenCalledWith('/extensions/plugin/operations/op-fixture?wait=true'); expect(result).toEqual({ slug: 'market-plugin', version: '2.0.0', warnings: [] });
  });

  it('D successful real mutation invalidates both catalog and installed queries', async () => {
    const actual = await vi.importActual<typeof import('@/lib/marketplace')>('@/lib/marketplace');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    vi.spyOn(marketplaceApi, 'install').mockResolvedValue({ slug: 'market-plugin', version: '2.0.0', warnings: [] });
    function Mutation() {
      const mutation = actual.useMarketplaceInstall();
      return <button onClick={() => mutation.mutate({ pluginId: 'market-plugin', version: '2.0.0', previewToken: 'preview-token', confirmMigrations: true })}>Run</button>;
    }
    await render(<QueryClientProvider client={client}><Mutation /></QueryClientProvider>);
    await click('Run');
    await waitForUI(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['extensions', 'marketplace', 'catalog'] });
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['plugins', 'installed'] });
    });
    client.clear();
  });

  it.each([
    [404, 'notFound'], [409, 'conflict'], [413, 'tooLarge'], [422, 'invalidPackage'],
    [502, 'unavailable'], [503, 'unavailable'], [504, 'timeout'], [500, 'genericError'],
  ] as const)('D maps HTTP %s to a visible localized error', async (status, key) => {
    mutateAsync.mockRejectedValue({ status });
    await open(); await click('Install'); await click('Confirm installation');
    await waitForUI(() => expect(document.body.textContent).toContain(en.plugins.marketplace[key]));
  });

  it.each([
    [ApiErrorCodes.MARKETPLACE_PLUGIN_NOT_FOUND, 'notFound'], [ApiErrorCodes.PLUGIN_OPERATION_IN_PROGRESS, 'conflict'], [ApiErrorCodes.PAYLOAD_TOO_LARGE, 'tooLarge'],
    [ApiErrorCodes.MARKETPLACE_DIGEST_MISMATCH, 'invalidPackage'], [ApiErrorCodes.MARKETPLACE_DOWNLOAD_UNAVAILABLE, 'unavailable'], [ApiErrorCodes.MARKETPLACE_NOT_CONFIGURED, 'notConfigured'],
    [ApiErrorCodes.MARKETPLACE_DOWNLOAD_TIMEOUT, 'timeout'], [ApiErrorCodes.PLUGIN_TEST_SIGNING_CONFLICT, 'testSigningDisabled'], [ApiErrorCodes.PLUGIN_REINSTALL_CONFLICT, 'reinstallRequired'], [ApiErrorCodes.DATABASE_UNAVAILABLE, 'unavailable'], [ApiErrorCodes.SHARED_PROTECTION_UNAVAILABLE, 'unavailable'], [ApiErrorCodes.QUOTE_CHANGED, 'genericError'],
  ])('D maps code %s to its clear message', async (code, key) => {
    expect(marketplaceErrorKey({ code })).toBe(key);
    mutateAsync.mockRejectedValue({ code });
    await open(); await click('Install'); await click('Confirm installation');
    await waitForUI(() => expect(document.body.textContent).toContain(en.plugins.marketplace[key as keyof typeof en.plugins.marketplace]));
  });

  it.each([
    [{ trustLevel: 'signed', signingRoot: 'official' }, true, 'Verified'],
    [{ trustLevel: 'signed', signingRoot: 'test' }, true, 'Test-signed'],
    [{ trustLevel: 'unsigned', signingRoot: null }, true, 'Unsigned'],
    [{ trustLevel: 'builtin', signingRoot: null }, true, 'Built-in'],
    [{ trustLevel: 'signed', signingRoot: null }, true, 'Reinstall required'],
    [{ trustLevel: 'signed', signingRoot: 'test' }, false, 'Test signing disabled'],
  ] as const)('E renders trust state %s as %s / %s without verifying a test root', async (plugin, mode, label) => {
    await render(<PluginTrustLabel plugin={plugin} testSigningMode={mode} />);
    expect(container.getElementsByTagName('span')[0].textContent).toBe(label);
    if (plugin.signingRoot === 'test') expect(container.textContent).not.toContain('Verified');
  });

  it('F renders an attention banner inside protected main only when mode is on', async () => {
    await render(<AdminShell><h1>Dashboard</h1></AdminShell>);
    expect(container.getElementsByTagName('main')[0].textContent).toContain('Test signing mode');
    expect(container.getElementsByTagName('strong')[0].parentElement?.className).toContain('bg-attention-soft');
    expect(container.getElementsByTagName('strong')[0].parentElement?.className).toContain('mb-6');
    mocks.status.mockReturnValue({ data: { configured: true, testSigningMode: false } });
    await render(<AdminShell><h1>Dashboard</h1></AdminShell>);
    expect(container.textContent).not.toContain('Test signing mode');
  });

  it.each(['/en/auth/login', '/en/auth/forgot-password', '/en/install'])('F public page %s renders no banner and makes no status call', async (pathname) => {
    mocks.pathname = pathname;
    await render(<AdminShell><h1>Public page</h1></AdminShell>);
    expect(container.textContent).not.toContain('Test signing mode');
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it('G every marketplace string is present and nonempty in all three merchant dictionaries', () => {
    const leaves = (value: Record<string, unknown>, prefix = ''): string[] => Object.entries(value).flatMap(([key, item]) => {
      if (typeof item === 'string') { expect(item.trim()).not.toBe(''); return [`${prefix}${key}`]; }
      return leaves(item as Record<string, unknown>, `${prefix}${key}.`);
    });
    expect(leaves(hans.plugins.marketplace).sort()).toEqual(leaves(en.plugins.marketplace).sort());
    expect(leaves(hant.plugins.marketplace).sort()).toEqual(leaves(en.plugins.marketplace).sort());
  });
});
