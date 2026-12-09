import { resolveServerApiOrigin } from '@/lib/server-api-url';

/**
 * The scripts the storefront carries for the plugins switched on for this store.
 *
 * A plugin's script is the plugin's own — written, served and switched on by the plugin, under
 * the plugin's routes — and the storefront knows nothing about what it does. What the storefront
 * does is ask the Core API which scripts to carry and put one `<script>` per answer on the page.
 * The question is asked on the server, once per cache window, so a page render does not wait on
 * it more than once, and fails closed: a timeout or an unreachable API means no script. Server only.
 */

const CACHE_TTL_MS = 30_000;
const FETCH_TIMEOUT_MS = 1500;

// A store carries a few scripts; a longer list is not an answer to trust.
const MAX_SCRIPTS = 12;
const SCRIPT_SRC_MAX_LENGTH = 512;
// A path on this origin, under one plugin's routes. No dot-segment, no backslash, no whitespace
// and no character that could end an attribute: the address is rendered into a page.
const SCRIPT_SRC = /^\/api\/v1\/extensions\/plugin\/[a-z0-9][a-z0-9-]{0,63}\/[A-Za-z0-9._~!$&*+,;=:@%/?#()-]+$/;

let cached: { expiresAt: number; scripts: string[] } | null = null;

/** Test hook: forget the cached list. */
export function resetStorefrontPluginScriptsCache(): void {
  cached = null;
}

/**
 * Whether an address is one the storefront will carry: a path on the storefront's own origin,
 * under a plugin's routes, that leads nowhere else. Anything else in the answer is left out.
 */
export function isStorefrontPluginScript(src: unknown): src is string {
  if (typeof src !== 'string' || src.length === 0 || src.length > SCRIPT_SRC_MAX_LENGTH) return false;
  if (!SCRIPT_SRC.test(src) || src.includes('..') || src.includes('//')) return false;
  return true;
}

function readScripts(payload: unknown): string[] {
  const data = payload && typeof payload === 'object' ? (payload as { data?: unknown }).data : null;
  const items = data && typeof data === 'object' ? (data as { scripts?: unknown }).scripts : null;
  if (!Array.isArray(items)) return [];
  const scripts: string[] = [];
  for (const item of items.slice(0, MAX_SCRIPTS)) {
    const src = item && typeof item === 'object' ? (item as { src?: unknown }).src : item;
    if (isStorefrontPluginScript(src) && !scripts.includes(src)) scripts.push(src);
  }
  return scripts;
}

/** The scripts to carry, as they were last read; empty before the first answer and once the window has passed. */
export async function storefrontPluginScripts(options: { apiOrigin?: string; now?: () => number } = {}): Promise<string[]> {
  const now = options.now ?? Date.now;
  if (cached && cached.expiresAt > now()) return cached.scripts;

  let scripts: string[] = [];
  try {
    const origin = (options.apiOrigin ?? (await resolveServerApiOrigin())).replace(/\/$/, '');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(`${origin}/api/v1/storefront/plugin-scripts`, {
        signal: controller.signal,
        cache: 'no-store',
        headers: { accept: 'application/json' },
      });
      if (response.ok) scripts = readScripts(await response.json());
    } finally {
      clearTimeout(timeout);
    }
  } catch {
    scripts = [];
  }

  cached = { expiresAt: now() + CACHE_TTL_MS, scripts };
  return scripts;
}
