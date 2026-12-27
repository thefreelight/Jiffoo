import type { NativePaymentMethod, NativePluginModulePayments } from './payments';
import { NATIVE_PLUGIN_MODULES } from './registry';
import type { NativePluginModuleSettings } from './settings';

/**
 * The composition points of native plugin modules: the places where the core hands work to the
 * modules a build compiled in. The open-source build compiles none, so every function here does
 * nothing until `registry.ts` lists a module.
 */

/** What a module can rely on: the instance's database. A module that needs another binding says so in its own types. */
export interface NativePluginModuleEnv {
  DB: D1Database;
}

/**
 * A script a module puts on the storefront's pages — the recorder of an analytics plugin, the
 * launcher of a support plugin. It is always the module's own: a same-origin path under the
 * module's routes, which the module itself answers.
 */
export interface NativeStorefrontScript {
  /** An absolute path on the storefront's origin: `/api/v1/extensions/plugin/<slug>/…`. */
  src: string;
}

export interface NativeStoreEvent {
  id?: string;
  type: string;
  payload: unknown;
}

export interface NativePluginModule {
  growth?: import('../growth-jobs').GrowthProvider;
  /** The plugin's slug. */
  id: string;
  /** Answers the module's own routes; null when the request is not one of them. */
  tryRoute?(
    request: Request,
    env: NativePluginModuleEnv,
    waitUntil: (promise: Promise<unknown>) => void,
  ): Promise<Response | null>;
  /**
   * Told about a store event. A module that talks to the outside world queues the work here and
   * sends it from its scheduled work, so the store's own processing never waits on it.
   */
  onStoreEvent?(env: NativePluginModuleEnv, event: NativeStoreEvent): Promise<unknown>;
  /** The module's share of the core's scheduled run. */
  runScheduledWork?(env: NativePluginModuleEnv): Promise<unknown>;
  /**
   * Crawlers whose page requests the module wants kept when the storefront reports one (the same
   * tokens the traffic rules name as `crawlerBots`: lower-case words, matched as whole words in a
   * user agent). Asked when a report is judged. A module with nothing to keep leaves it out; a
   * module that fails changes nothing — the rules alone decide then.
   */
  crawlerTokens?(env: NativePluginModuleEnv): Promise<readonly string[]>;
  /**
   * The scripts the module wants on the storefront's pages while the instance has the plugin
   * enabled. The storefront reads them through `GET /api/v1/storefront/plugin-scripts`. Whether
   * its own settings call for a script is the module's judgement, made in the module; a module
   * that fails changes nothing — the others are still listed.
   */
  storefrontScripts?(env: NativePluginModuleEnv): Promise<readonly NativeStorefrontScript[]>;
  /** The module's settings form for the Admin. A module without settings leaves it out. */
  settings?: NativePluginModuleSettings;
  /**
   * The payment method the module adds to the storefront's list, or null while its settings do
   * not make it usable. Asked only while the plugin is enabled, with its settings.
   */
  paymentMethod?(settings: Record<string, unknown>): Omit<NativePaymentMethod, 'name'> | null;
  /** How the core takes, checks and returns payments through the module. */
  payments?: NativePluginModulePayments;
}

type EventListener = NativePluginModule & {
  onStoreEvent: NonNullable<NativePluginModule['onStoreEvent']>;
};

/** The slugs of the modules compiled into this worker; `/health` reports them. */
export function compiledNativePluginModules(): string[] {
  return NATIVE_PLUGIN_MODULES.map((module) => module.id);
}

/**
 * Every crawler token the compiled-in modules name, in list order, each once. A module that
 * fails is left out; the others are still heard.
 */
export async function nativePluginModuleCrawlerTokens(env: NativePluginModuleEnv): Promise<string[]> {
  const tokens: string[] = [];
  for (const module of NATIVE_PLUGIN_MODULES) {
    if (!module.crawlerTokens) continue;
    try {
      for (const token of await module.crawlerTokens(env)) {
        const value = typeof token === 'string' ? token.trim().toLowerCase() : '';
        if (value !== '' && !tokens.includes(value)) tokens.push(value);
      }
    } catch {
      // Reported by the module's own logging; the rules alone decide for now.
    }
  }
  return tokens;
}

/** The module compiled in under this slug, if the build brought one. */
export function nativePluginModuleById(id: unknown): NativePluginModule | undefined {
  return typeof id === 'string' ? NATIVE_PLUGIN_MODULES.find((module) => module.id === id) : undefined;
}

/** Where a module's scripts are served on a storefront: under its own routes. */
export function nativeModuleScriptBase(id: string): string {
  return `/api/v1/extensions/plugin/${id}/`;
}

const SCRIPT_SRC_MAX_LENGTH = 512;
// The characters a script's own path may carry. No dot-segment, no backslash, no whitespace and no
// character that could end an attribute: the list is rendered into a page.
const SCRIPT_TAIL = /^[A-Za-z0-9._~!$&*+,;=:@%/?#()-]+$/;

/**
 * Whether an address is a script of the module named: a path on the storefront's own origin,
 * under the module's routes, leading nowhere else. Anything else — another origin, another
 * module's routes, a protocol-relative address, a path that climbs out — is not rendered.
 */
export function isNativeModuleScript(id: unknown, src: unknown): src is string {
  if (typeof id !== 'string' || typeof src !== 'string' || src.length > SCRIPT_SRC_MAX_LENGTH) return false;
  const base = nativeModuleScriptBase(id);
  if (!src.startsWith(base)) return false;
  const tail = src.slice(base.length);
  if (tail === '' || !SCRIPT_TAIL.test(tail) || tail.includes('..')) return false;
  return !src.includes('//');
}

/**
 * The scripts the storefront is to carry, in module order, each address once: what each module
 * that `isEnabled` says the instance has switched on names, kept to the module's own paths. The
 * gate is handed in because this file reads no table of its own. The open-source build has none.
 */
export async function nativePluginModuleStorefrontScripts(
  env: NativePluginModuleEnv,
  isEnabled: (id: string) => Promise<boolean>,
): Promise<NativeStorefrontScript[]> {
  const scripts: NativeStorefrontScript[] = [];
  for (const module of NATIVE_PLUGIN_MODULES) {
    if (!module.storefrontScripts) continue;
    try {
      if (!(await isEnabled(module.id))) continue;
      for (const script of await module.storefrontScripts(env)) {
        if (isNativeModuleScript(module.id, script?.src) && !scripts.some((kept) => kept.src === script.src)) {
          scripts.push({ src: script.src });
        }
      }
    } catch {
      // A module whose switch or scripts cannot be read has no scripts for now; the others are still heard.
    }
  }
  return scripts;
}

export async function tryNativePluginModuleRoutes(
  request: Request,
  env: NativePluginModuleEnv,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response | null> {
  for (const module of NATIVE_PLUGIN_MODULES) {
    if (!module.tryRoute) continue;
    const response = await module.tryRoute(request, env, waitUntil);
    if (response) return response;
  }
  return null;
}

export interface NativeModuleOutcome {
  id: string;
  status: 'fulfilled' | 'rejected';
  error?: string;
}

/** Tells every module about a store event. A module that fails is reported; it stops neither the others nor the event. */
export async function notifyNativePluginModules(
  env: NativePluginModuleEnv,
  event: NativeStoreEvent,
): Promise<NativeModuleOutcome[]> {
  const listeners: EventListener[] = NATIVE_PLUGIN_MODULES.filter((module): module is EventListener =>
    Boolean(module.onStoreEvent),
  );
  const outcomes = await Promise.allSettled(listeners.map((module) => module.onStoreEvent(env, event)));
  return outcomes.map((outcome, index): NativeModuleOutcome => {
    const id = listeners[index]?.id ?? 'unknown';
    if (outcome.status === 'fulfilled') return { id, status: 'fulfilled' };
    return { id, status: 'rejected', error: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason) };
  });
}

/** Runs every module's scheduled work and reports each one, so a module's failure is visible and stops nothing else. */
export async function runNativePluginModuleWork(env: NativePluginModuleEnv): Promise<Record<string, unknown>> {
  const report: Record<string, unknown> = {};
  for (const module of NATIVE_PLUGIN_MODULES) {
    if (!module.runScheduledWork) continue;
    try {
      report[module.id] = await module.runScheduledWork(env);
    } catch (error) {
      report[module.id] = { error: error instanceof Error ? error.message : String(error) };
    }
  }
  return report;
}
