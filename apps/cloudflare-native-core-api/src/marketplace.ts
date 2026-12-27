import { growthProviders, growthWorkspace, runGrowthQueue } from './growth-jobs';
import { adminHasPermission, requireAdminPermission } from './admin-access';
import { ADMIN_PERMISSIONS } from '../../../packages/shared/src/domain/rbac';
import { growthSummary } from './growth-summary';
import { authenticateNativeAdmin, type NativeAuthEnv } from './auth';
import {
  buildNativeCatalogResponse,
  deliveryRequestHeaders,
  officialPackageRoute,
  parsePlatformConnection,
  parseStoredLicenseSettings,
  requiresPlatformEntitlement,
  type NativeCatalogItem,
  type PlatformDeliveryCredentials,
} from './marketplace-mapping';
import { installThemePackage, readActiveThemeSnapshot } from './theme-install';
import { compiledNativePluginModules } from './native-plugin-modules/runtime';

type Env = NativeAuthEnv & {
  DB: D1Database;
  MARKET_API_URL?: string;
  PLATFORM_API_BASE_URL?: string;
  PLATFORM_API?: Fetcher;
  ASSETS: { put(key: string, value: Uint8Array): Promise<unknown> };
};

const NATIVE_INSTALLABLE_PLUGINS = new Set(['wallet', 'affiliate', 'creator-crm', 'coupon', 'subscription', 'shipping', 'bokmoo-connect', 'support-hub', 'visitor-identification', 'aeo-booster', 'lead-capture', 'competitor-watch', 'experiments', 'funnel-insights', 'email-campaigns', 'hubspot-sync', 'programmatic-seo', 'abm-pages', 'ad-creative', 'playbook-runtime', 'agentra-connect', 'seo', 'game-stats', 'traffic-analytics']);

function baseUrl(env: Env): string {
  return (env.PLATFORM_API_BASE_URL?.trim() || env.MARKET_API_URL?.trim() || 'https://platform-api.jiffoo.com/api').replace(/\/+$/, '');
}

// A dead platform origin (e.g. Cloudflare 522) can take ~20s per attempt before
// failing; cap it so admin UIs see the offline state quickly instead of hanging.
const PLATFORM_FETCH_TIMEOUT_MS = 10_000;

async function platformCatalog(env: Env): Promise<NativeCatalogItem[]> {
  const target = `${baseUrl(env)}/marketplace/official/catalog`;
  const response = env.PLATFORM_API
    ? await env.PLATFORM_API.fetch(new Request(target, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(PLATFORM_FETCH_TIMEOUT_MS) }))
    : await fetch(target, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(PLATFORM_FETCH_TIMEOUT_MS) });
  const body = await response.json().catch(() => null) as { data?: { items?: NativeCatalogItem[] }; error?: { message?: string } } | null;
  if (!response.ok || !Array.isArray(body?.data?.items)) {
    throw new Error(body?.error?.message || `Official marketplace request failed (${response.status})`);
  }
  return body.data.items;
}

async function installedPluginStates(env: Env): Promise<Map<string, boolean>> {
  const result = await env.DB.prepare(
    "SELECT plugin_slug, enabled FROM native_plugin_instances WHERE instance_key = 'default'",
  ).all<{ plugin_slug: string; enabled: number }>();
  return new Map(result.results.map((row) => [row.plugin_slug, row.enabled === 1]));
}

function failure(error: unknown): Response {
  return Response.json({ success: false, error: {
    code: 'NATIVE_MARKETPLACE_UNAVAILABLE',
    message: error instanceof Error ? error.message : 'Official marketplace is unavailable',
  } }, { status: 503, headers: { 'cache-control': 'no-store', 'x-jiffoo-runtime': 'cloudflare-native-marketplace' } });
}

// Packages are read through the platform, which streams them from storage; a
// large theme needs longer than a catalog lookup.
const PLATFORM_PACKAGE_TIMEOUT_MS = 120_000;

async function platformRequest(env: Env, path: string, init: RequestInit, timeoutMs = PLATFORM_FETCH_TIMEOUT_MS): Promise<Response> {
  const target = `${baseUrl(env)}${path}`;
  const request = new Request(target, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  return env.PLATFORM_API ? env.PLATFORM_API.fetch(request) : fetch(request);
}

async function readRow(env: Env, sql: string, ...values: unknown[]): Promise<Record<string, unknown> | null> {
  try {
    const statement = env.DB.prepare(sql);
    const bound = values.length > 0 ? statement.bind(...values) : statement;
    if (typeof bound.first !== 'function') return null;
    return await bound.first<Record<string, unknown>>();
  } catch {
    return null;
  }
}

/** What this instance can present to the platform to prove an entitlement:
 * a Pro membership license key in the system settings, a device-authorised
 * platform connection, or both. Anything unreadable counts as absent. */
async function deliveryCredentials(env: Env): Promise<PlatformDeliveryCredentials> {
  const [settings, connection] = await Promise.all([
    readRow(env, 'SELECT settings FROM native_settings WHERE id = ?1', 'system'),
    readRow(env, "SELECT value FROM runtime_metadata WHERE key = 'platform_connection'"),
  ]);
  return {
    licenseKey: parseStoredLicenseSettings(typeof settings?.settings === 'string' ? settings.settings : null),
    connection: parsePlatformConnection(typeof connection?.value === 'string' ? connection.value : null),
  };
}

function membershipRequiredResponse(details: unknown): Response {
  const purchaseUrl = details && typeof details === 'object' && typeof (details as { purchaseUrl?: unknown }).purchaseUrl === 'string'
    ? (details as { purchaseUrl: string }).purchaseUrl
    : 'https://platform-api.jiffoo.com/membership';
  return Response.json({ success: false, error: {
    code: 'MEMBERSHIP_REQUIRED',
    message: 'This official extension requires an active Jiffoo Pro membership. Connect this instance to Jiffoo Platform or add the membership license key, then try again.',
    details: { purchaseUrl },
  } }, { status: 402, headers: { 'cache-control': 'no-store', 'x-jiffoo-runtime': 'cloudflare-native-marketplace' } });
}

async function licensedPlugins(env: Env, installed: Map<string, boolean>, candidates: string[]) {
  const enabled = candidates.filter(slug => installed.get(slug));
  if (!enabled.length) return new Set<string>();
  const credentials = await deliveryCredentials(env);
  if (!credentials.licenseKey && !credentials.connection) return new Set<string>();
  const catalog = await platformCatalog(env);
  // Free-base package access is not proof of a paid feature grant.
  const grants = await Promise.all(enabled.map(async slug => {
    const item = catalog.find(entry => entry.kind === 'plugin' && entry.slug === slug);
    const version = item?.sellableVersion || item?.currentVersion;
    if (!item?.installable || !version || item.freeBase || item.packageAccess !== 'license' ||
      !['member', 'subscription', 'one_time'].includes(item.pricingModel ?? '')) return null;
    const result = await platformRequest(env, officialPackageRoute('plugin', slug, version), {
      method: 'HEAD', redirect: 'error', headers: deliveryRequestHeaders(credentials),
    }, 4000).catch(() => null);
    return result?.status === 200 ? slug : null;
  }));
  const paid = new Set(grants.filter((slug): slug is string => slug !== null));
  return paid;
}

async function authorizedProviders(env: Env) {
  const providers = growthProviders();
  if (!providers.size) return providers;
  const grants = await licensedPlugins(env, await installedPluginStates(env), [...providers.keys()]);
  for (const slug of providers.keys()) if (!grants.has(slug)) providers.delete(slug);
  if (!providers.has('lead-capture')) {
    providers.delete('email-campaigns');
    providers.delete('hubspot-sync');
  }
  if (!providers.has('hubspot-sync')) providers.delete('playbook-runtime');
  return providers;
}

export async function runPaidGrowthJobs(env: Env) {
  if (!growthProviders().size) return { processed: 0 };
  return runGrowthQueue(env, await authorizedProviders(env));
}

export async function tryNativeMarketplace(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path === '/api/v1/admin/market/growth/jobs' && ['GET', 'POST'].includes(request.method)) {
    const gate = await requireAdminPermission(request, env, ADMIN_PERMISSIONS.PLUGINS_WRITE);
    if (!gate.ok) return gate.response;
    const headers = { 'cache-control': 'private, no-store' };
    if (![ADMIN_PERMISSIONS.DASHBOARD_READ, ADMIN_PERMISSIONS.PLUGINS_READ].every(p => adminHasPermission(gate.access, p))) {
      return Response.json({ success: false, error: { code: 'FORBIDDEN' } }, { status: 403, headers });
    }
    try {
      const data = await growthWorkspace(env, await authorizedProviders(env), request);
      return Response.json({ success: true, data }, { headers });
    } catch {
      return Response.json({ success: false, error: { code: 'GROWTH_JOB_UNAVAILABLE' } }, { status: 400, headers });
    }
  }
  if (request.method === 'GET' && path === '/api/v1/admin/market/growth') {
    const gate = await requireAdminPermission(request, env, ADMIN_PERMISSIONS.DASHBOARD_READ);
    if (!gate.ok) return gate.response;
    const respond = (data: unknown) => Response.json({ success: true, data }, {
      headers: { 'cache-control': 'private, no-store' },
    });
    const can = (permission: Parameters<typeof adminHasPermission>[1]) => adminHasPermission(gate.access, permission);
    if (!can(ADMIN_PERMISSIONS.PLUGINS_READ)) return respond([]);
    try {
      const installed = await installedPluginStates(env);
      const candidates = ['affiliate', 'programmatic-seo', 'aeo-booster'];
      if (can(ADMIN_PERMISSIONS.PLUGINS_WRITE)) candidates.push('creator-crm');
      if (can(ADMIN_PERMISSIONS.SUPPORT_READ)) candidates.push('support-hub');
      const paid = await licensedPlugins(env, installed, candidates);
      return respond(await growthSummary(env, paid, installed.get('traffic-analytics') === true, url.searchParams.get('tz')));
    } catch {
      return respond([]);
    }
  }
  const install = path.match(/^\/api\/v1\/admin\/market\/extensions\/([a-z0-9][a-z0-9-]{0,63})\/install$/);
  if (request.method !== 'GET' && !(request.method === 'POST' && install)) return null;
  if (!install && path !== '/api/v1/admin/market/official-catalog' && path !== '/api/v1/admin/market/health') return null;
  if (!(await authenticateNativeAdmin(request, env))) {
    return Response.json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Administrator authentication is required' } }, { status: 401 });
  }
  if (install && request.method === 'POST') {
    const body = await request.clone().json().catch(() => null) as { kind?: string; version?: string } | null;
    if (body?.kind !== 'plugin' && body?.kind !== 'theme' && body?.kind !== 'theme-shop') return null;
    const catalogKind = body.kind === 'theme' || body.kind === 'theme-shop' ? 'theme' : 'plugin';
    // A plugin is implemented on the Native line when it is compiled into this worker as a module;
    // the list above names the ones that predate modules. Whether the instance may have it is the
    // platform's decision, taken below from the platform catalog.
    if (body.kind === 'plugin' && !NATIVE_INSTALLABLE_PLUGINS.has(install[1]) && !compiledNativePluginModules().includes(install[1])) {
      return Response.json({ success: false, error: { code: 'NATIVE_PLUGIN_NOT_IMPLEMENTED', message: `Native installation is not implemented for ${install[1]}` } }, { status: 501 });
    }
    try {
      const catalog = await platformCatalog(env);
      const item = catalog.find((candidate) => candidate.slug === install[1] && candidate.kind === catalogKind && candidate.installable);
      if (!item) return Response.json({ success: false, error: { code: 'ARTIFACT_NOT_FOUND', message: `Official ${body.kind} "${install[1]}" is not installable` } }, { status: 404 });
      const version = body.version || item.sellableVersion || item.currentVersion || item.versions?.find((entry) => entry.isCurrent)?.version || '0.0.1';
      // A non-free item is only ever obtained from the platform's authorized
      // package route. The platform decides whether this instance is entitled;
      // a public package URL in the catalog is never used for such an item.
      let entitlement: PlatformDeliveryCredentials | null = null;
      // An item with a free base is handed to everyone, yet its package stays
      // private: the platform names it through an install grant, never through
      // a public URL.
      let grantedPackageUrl: string | null = null;
      if (requiresPlatformEntitlement(item)) {
        entitlement = await deliveryCredentials(env);
        if (!entitlement.licenseKey && !entitlement.connection) return membershipRequiredResponse(null);
        const access = await platformRequest(env, officialPackageRoute(catalogKind, item.slug, version), { method: 'HEAD', headers: deliveryRequestHeaders(entitlement) });
        if (access.status === 402) {
          const denial = await access.json().catch(() => null) as { error?: { details?: unknown } } | null;
          return membershipRequiredResponse(denial?.error?.details);
        }
        if (!access.ok) return failure(new Error(`Official marketplace request failed (${access.status})`));
      } else if (item.freeBase && catalogKind === 'theme') {
        const authorization = await platformRequest(env, `/marketplace/official/catalog/${encodeURIComponent(item.slug)}/authorize-install`, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ userId: 'native-install', version }),
        });
        const answer = await authorization.json().catch(() => null) as { data?: { allowed?: boolean; packageUrl?: string | null } } | null;
        if (!authorization.ok || !answer?.data?.allowed || !answer.data.packageUrl) {
          return failure(new Error(`Official marketplace authorization failed (${authorization.status})`));
        }
        grantedPackageUrl = answer.data.packageUrl;
      }
      if (body.kind === 'theme' || body.kind === 'theme-shop') {
        let packageResponse: Response;
        if (entitlement) {
          packageResponse = await platformRequest(env, officialPackageRoute(catalogKind, item.slug, version), { method: 'GET', headers: deliveryRequestHeaders(entitlement) }, PLATFORM_PACKAGE_TIMEOUT_MS);
        } else if (grantedPackageUrl) {
          packageResponse = env.PLATFORM_API
            ? await env.PLATFORM_API.fetch(new Request(grantedPackageUrl))
            : await fetch(grantedPackageUrl);
        } else {
          const packageUrl = item.versions?.find((entry) => entry.version === version)?.packageUrl
            || item.versions?.[0]?.packageUrl;
          if (!packageUrl) return Response.json({ success: false, error: { code: 'ARTIFACT_NOT_FOUND', message: `Official theme "${install[1]}" has no package for ${version}` } }, { status: 404 });
          packageResponse = env.PLATFORM_API
            ? await env.PLATFORM_API.fetch(new Request(packageUrl))
            : await fetch(packageUrl);
        }
        if (!packageResponse.ok) return failure(new Error(`Theme package request failed (${packageResponse.status})`));
        const installed = await installThemePackage(env, {
          slug: install[1], version, packageBytes: await packageResponse.arrayBuffer(),
        });
        return Response.json({ success: true, data: { ...installed, source: 'official-market', installedAt: new Date().toISOString() } }, { headers: { 'cache-control': 'no-store', 'x-jiffoo-runtime': 'cloudflare-native-marketplace' } });
      }
      const now = new Date().toISOString();
      await env.DB.prepare(`INSERT INTO native_plugin_instances
        (id, plugin_slug, instance_key, enabled, config_json, encrypted_secrets_json, created_at, updated_at)
        VALUES (?1, ?2, 'default', 1, '{}', '{}', ?3, ?3)
        ON CONFLICT(plugin_slug, instance_key) DO UPDATE SET enabled = 1, updated_at = excluded.updated_at`)
        .bind(crypto.randomUUID(), install[1], now).run();
      return Response.json({ success: true, data: { slug: install[1], kind: 'plugin', version, source: 'official-market', installedAt: now } }, { headers: { 'cache-control': 'no-store', 'x-jiffoo-runtime': 'cloudflare-native-marketplace' } });
    } catch (error) {
      return failure(error);
    }
  }
  const startedAt = Date.now();
  try {
    const [items, installed] = await Promise.all([platformCatalog(env), installedPluginStates(env)]);
    if (path.endsWith('/health')) {
      return Response.json({ success: true, data: {
        officialMarketOnly: true,
        signatureMode: 'platform-managed',
        officialKeyPresent: true,
        marketApiUrl: baseUrl(env),
        marketOnline: true,
        marketLatencyMs: Date.now() - startedAt,
        marketStatus: 200,
      } }, { headers: { 'cache-control': 'no-store', 'x-jiffoo-runtime': 'cloudflare-native-marketplace' } });
    }
    const data = buildNativeCatalogResponse(items, installed);
    const activeTheme = await readActiveThemeSnapshot(env).catch(() => null);
    if (activeTheme?.data) {
      for (const item of data.items) {
        if (item.kind !== 'theme' || item.slug !== activeTheme.data.slug) continue;
        item.installState = 'installed';
        item.source = 'installed';
        item.installedVersion = activeTheme.data.version;
        item.updateAvailable = item.version !== activeTheme.data.version;
      }
    }
    return Response.json({ success: true, data }, {
      headers: { 'cache-control': 'no-store', 'x-jiffoo-runtime': 'cloudflare-native-marketplace' },
    });
  } catch (error) {
    return failure(error);
  }
}
