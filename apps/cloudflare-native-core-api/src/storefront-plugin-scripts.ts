/**
 * The scripts the storefront carries for the plugins it has switched on.
 *
 * A plugin's own script — a recorder, a launcher — is the plugin's to write and to serve, under
 * the plugin's own routes. The core names no plugin and no script here. It tells the storefront
 * which modules compiled into this worker have a script to carry while they are enabled, and
 * keeps every address to the module's own routes. The storefront asks when it renders a page and
 * carries what it is told as one `<script>` per address; the browser then fetches each from the
 * module that named it, as any other request.
 *
 * Routes:
 *   - storefront:  GET  /api/v1/storefront/plugin-scripts
 */

import { nativePluginModuleStorefrontScripts } from './native-plugin-modules/runtime';
import { isNativePluginEnabled, type NativePluginStateEnv } from './plugin-enabled';

type ScriptEnv = NativePluginStateEnv;

const PATH = '/api/v1/storefront/plugin-scripts';
const RUNTIME_HEADERS = { 'x-jiffoo-runtime': 'cloudflare-native-storefront-plugin-scripts' };

export async function tryNativeStorefrontPluginScripts(request: Request, env: ScriptEnv): Promise<Response | null> {
  if (new URL(request.url).pathname !== PATH) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return Response.json({ success: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET' } }, {
      status: 405,
      headers: { ...RUNTIME_HEADERS, allow: 'GET, HEAD' },
    });
  }
  // A plugin switched on or off shows on the next page: the storefront keeps its own short cache.
  const scripts = await nativePluginModuleStorefrontScripts(env, (id) => isNativePluginEnabled(env, id));
  return Response.json({ success: true, data: { scripts } }, {
    headers: { ...RUNTIME_HEADERS, 'cache-control': 'no-store' },
  });
}
