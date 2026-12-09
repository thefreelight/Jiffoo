import { afterEach, describe, expect, it, vi } from 'vitest';

// The storefront's list of the scripts it is to carry: what the modules compiled into the
// worker name, while the instance has them switched on, and nothing else.
const { modules } = vi.hoisted(() => ({ modules: [] as Array<Record<string, unknown>> }));
vi.mock('./native-plugin-modules/registry', () => ({ NATIVE_PLUGIN_MODULES: modules }));

const { tryNativeStorefrontPluginScripts } = await import('./storefront-plugin-scripts');

const PATH = '/api/v1/storefront/plugin-scripts';

/** An instance whose plugin rows say which of the given slugs are switched on. */
function instance(...switchedOn: string[]) {
  const enabled = new Set(switchedOn);
  const env = {
    DB: {
      prepare: vi.fn(() => ({
        bind: vi.fn((slug: string) => ({ first: async () => ({ enabled: enabled.has(slug) ? 1 : 0 }) })),
      })),
    },
  } as never;
  return { env, prepare: env.DB.prepare as ReturnType<typeof vi.fn> };
}

describe('GET /api/v1/storefront/plugin-scripts', () => {
  afterEach(() => {
    modules.length = 0;
  });

  it('answers an empty list when the build compiled no module in, which is the open-source build', async () => {
    const response = await tryNativeStorefrontPluginScripts(new Request(`https://api.example${PATH}`), instance().env);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toEqual({ success: true, data: { scripts: [] } });
    expect(response?.headers.get('cache-control')).toBe('no-store');
  });

  it('is nobody else\u2019s route', async () => {
    expect(await tryNativeStorefrontPluginScripts(new Request('https://api.example/api/v1/store/context'), instance().env)).toBeNull();
    expect(await tryNativeStorefrontPluginScripts(new Request(`https://api.example${PATH}/more`), instance().env)).toBeNull();
  });

  it('refuses a method that does not read', async () => {
    const response = await tryNativeStorefrontPluginScripts(new Request(`https://api.example${PATH}`, { method: 'POST' }), instance().env);
    expect(response?.status).toBe(405);
    expect(response?.headers.get('allow')).toBe('GET, HEAD');
    await expect(response?.json()).resolves.toMatchObject({ success: false, error: { code: 'METHOD_NOT_ALLOWED' } });
  });

  it('reads the switch of each module that has scripts, and carries what the switched-on ones name', async () => {
    modules.push({ id: 'no-scripts' });
    modules.push({ id: 'first', storefrontScripts: async () => [{ src: '/api/v1/extensions/plugin/first/store/tracker.js' }] });
    modules.push({ id: 'second', storefrontScripts: async () => [{ src: '/api/v1/extensions/plugin/second/launcher.js' }] });
    const { env, prepare } = instance('first');

    const response = await tryNativeStorefrontPluginScripts(new Request(`https://api.example${PATH}`), env);
    await expect(response?.json()).resolves.toEqual({
      success: true,
      data: { scripts: [{ src: '/api/v1/extensions/plugin/first/store/tracker.js' }] },
    });
    expect(response?.headers.get('x-jiffoo-runtime')).toBe('cloudflare-native-storefront-plugin-scripts');
    // Only a module that has a script is asked about; one without is never looked up.
    expect(prepare).toHaveBeenCalledTimes(2);
  });

  it('still answers when a plugin\u2019s row cannot be read', async () => {
    modules.push({ id: 'first', storefrontScripts: async () => [{ src: '/api/v1/extensions/plugin/first/a.js' }] });
    const env = {
      DB: { prepare: () => ({ bind: () => ({ first: async () => { throw new Error('no such table'); } }) }) },
    } as never;
    const response = await tryNativeStorefrontPluginScripts(new Request(`https://api.example${PATH}`), env);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toEqual({ success: true, data: { scripts: [] } });
  });
});
