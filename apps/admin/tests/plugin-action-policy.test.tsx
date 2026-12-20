// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { PluginActionPolicy } from '../components/plugins/PluginActionPolicy';

const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), delete: vi.fn(), mutateAsync: vi.fn() }));
vi.mock('../lib/api', () => ({ apiClient: mocks, unwrapApiResponse: (value: { data: unknown }) => value.data, isAdminApiError: (error: unknown) => Boolean(error && typeof error === 'object' && 'status' in error) }));
vi.mock('../lib/store', () => ({ useAuthStore: (selector: (state: unknown) => unknown) => selector({ user: { id: 'admin-one', username: 'Owner' } }) }));
vi.mock('../lib/hooks/use-api', () => ({ useUpdatePluginInstance: () => ({ mutateAsync: mocks.mutateAsync }) }));
vi.mock('shared/src/i18n/react', () => ({ useLocale: () => 'en' }));
let root: Root | undefined;
let container: HTMLDivElement;
async function render(permissions: string[] = []) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(<PluginActionPolicy slug="sample" installationId="installation-one" enabled actions={['sample.configure']} permissions={permissions} />));
}
async function click(text: string) {
  const button = [...document.querySelectorAll('button')].find(node => node.textContent === text);
  expect(button).toBeDefined();
  await act(async () => button!.click());
}
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.innerHTML = ''; vi.resetAllMocks(); vi.unstubAllGlobals(); });

it('requires confirmation before granting an installation action and preserves unrelated permissions', async () => {
  mocks.get.mockResolvedValue({ data: { items: [] } }); mocks.mutateAsync.mockResolvedValue({});
  await render(['commerce:orders.read']);
  await click('Allow installation');
  expect(mocks.mutateAsync).not.toHaveBeenCalled();
  await click('Confirm permission change');
  expect(mocks.mutateAsync).toHaveBeenCalledWith({ slug: 'sample', installationId: 'installation-one', grantedPermissions: ['commerce:orders.read', 'actions:sample.configure'] });
  expect(mocks.put).not.toHaveBeenCalled();
});

it('uses the canonical policy endpoint only after explicit administrator grant confirmation', async () => {
  mocks.get.mockResolvedValue({ data: { items: [] } }); mocks.put.mockResolvedValue({ data: { granted: true } });
  await render(['actions:sample.configure']);
  await click('Grant administrator action');
  expect(mocks.put).not.toHaveBeenCalled();
  await click('Confirm permission change');
  expect(mocks.put).toHaveBeenCalledWith('/admin/plugin-action-policy/grants/installation-one/admin-one/sample.configure', {});
  expect(mocks.mutateAsync).not.toHaveBeenCalled();
});

it('keeps personal grants disabled when the actor lacks policy authority', async () => {
  mocks.get.mockRejectedValue({ status: 403 });
  await render(['actions:sample.configure']);
  expect(container.textContent).toContain('A plugin policy authority must manage administrator grants.');
  expect([...container.querySelectorAll('button')].find(node => node.textContent === 'Grant administrator action')?.disabled).toBe(true);
  expect(mocks.put).not.toHaveBeenCalled();
});
