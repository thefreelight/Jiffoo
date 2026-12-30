import { attributionV1Methods, promotionV1Methods, refundV1Methods } from '@jiffoo/shared';
import { digitalDeliveryV1Methods, type DigitalDeliveryV1Output } from '@jiffoo/shared';
import { reserveDigitalDelivery, withDigitalDeliveryInvocation, type DigitalDeliveryAdmission } from './digital-delivery-scope';
/**
 * Plugin Runtime (Immediate Activation)
 *
 * Goal: make plugins usable immediately after ZIP install, without restarting the main API server.
 *
 * Constraint: Fastify cannot register new plugins after the root instance has booted.
 * Therefore we run internal-fastify plugins in an isolated Fastify instance and forward requests via inject().
 *
 * Instance-level features:
 * - Instance selection via ?installation= or ?installationId= query params
 * - Instance-level enable/disable check
 * - Header sanitization and injection (x-plugin-*, x-installation-*, x-user-*, x-platform-*)
 * - 30s timeout for all requests
 * - Structured audit logging
 *
 * Caller Injection Responsibility (Phase C - EXTENSIONS_BLUEPRINT.md):
 * - shop → plugin gateway: x-caller=shop (detected from referer/origin)
 * - admin → plugin gateway: x-caller=admin (detected from referer/origin)
 * - Caller is inferred by inferCaller() and injected via injectPlatformHeaders()
 * - All audit logs must include: caller, installationId, latencyMs, statusCode
 */

import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { randomUUID } from 'crypto';
import { assertTaskClaim, recordTaskPrincipal, withTaskScope, taskDeclarationIdentity, currentTaskPrincipal, taskPrincipalAllowed, type TaskClaim } from '@/core/plugins/tasks';
import type { TaskInput, PluginTasks, TaskHandlerOptions } from '@jiffoo/shared';
import { getPluginPackage, getInstanceById, getInstanceByKey, getPluginInstances } from './runtime-registry';
import { getDefaultInstance } from '@/core/extensions/registry';
import { timeCheckoutStage, type CheckoutStageObserver } from './checkout-timing';
export type { CheckoutStageObserver } from './checkout-timing';
import type { PluginManifest } from '@/core/extensions/shared/types';
import { pluginPackageStore } from '@/core/storage/plugin-package-store';
import { resolveCurrentPluginPackage, PluginPackageResolutionError } from '@/core/storage/current-plugin-package';
import { isContractV1Runtime, loadPluginEntryModule, PLUGIN_MODULE_LOAD_TIMEOUT_MS } from './plugin-module-loader';
import { validatePluginCompatibility, PluginLoaderError } from '@/core/extensions/shared/plugin-compatibility';
import {
  clearContractV1EventHandlers,
  registerContractV1Runtime,
} from './contract-v1-runtime';
import { withPluginMigrationGate, assertPluginNotPaused } from './plugin-migration-gate';
import { withPluginDatabaseInvocation, withPluginDatabaseHandler, isPluginDatabaseError } from './plugin-database';
import { pluginDatabaseLimit } from './plugin-database-test-control';
import { registerPluginStateReset } from '@/core/extensions/runtime/plugin-state';
import { recordPluginFailure, redactPluginFailure } from '@/core/extensions/runtime/failure';
import { readStoredPluginManifest } from '@/core/extensions/runtime/stored-manifest';
import { identityV1Methods, fulfillmentV1Methods, getPluginManifestIssues, isPluginBusinessError, isPluginManifest, notificationV3Methods, paymentV2Methods, PLUGIN_CONTRACT_VERSIONS, shippingV1Methods, taxV1Methods, validateServicePayload, validateServicePayloadSize, type TaxV1Method, type TaxV1Input, type TaxV1Output, type BoundPrincipal, type PluginContractName, type PluginEvent, type PluginEventHandler, type PluginServiceCall, type PluginServiceDependencyDeclaration, type ServiceResult } from '@jiffoo/shared';
import { providerInvocation, providerOutcomeToResult, providerRejection, serviceCoreError, serviceKey, servicePermission, serviceRegistrationsOf, SERVICE_CALL_DEFAULT_TIMEOUT_MS, SERVICE_CALL_MAX_DEPTH, SERVICE_CALL_MAX_TIMEOUT_MS, SERVICE_CALL_MIN_TIMEOUT_MS, type ServiceMethodSchemas } from '@/core/extensions/runtime/service-runtime';
import { listPaidOrders } from '@/core/extensions/commerce/commerce-query';
import { getPurchasableVariants } from '@/core/extensions/commerce/product-query';
import { readPluginCustomers } from '@/core/extensions/customers/customer-query';
import { claimServiceCall, fenceNotExecuted, markServiceCallUnknown, releaseServiceCallClaim, settleServiceCall, type ServiceCallHandle, type ServiceCallRow } from '@/core/extensions/runtime/service-ledger';
import { prisma } from '@/config/database';
import type { PluginInstall } from '@prisma/client';
import { createRegistryRefresh } from './registry-refresh';
import { getPluginTimeoutMs, MAX_RESPONSE_SIZE_BYTES, PLUGIN_REGISTER_TIMEOUT_MS } from '@/core/extensions/runtime/gateway-protection';
import { ContractCallError, PluginGatewayError, contractGatewayError, type PluginGatewayErrorCode } from '@/core/extensions/runtime/contract-errors';
import { type ContractName, type PluginContractVersion } from '@/core/extensions/runtime/contract-versions';
import { ApiError, sendMappedError, isDatabaseUnavailable } from '@/utils/api-errors';
import { observeWorkerShutdownForTest } from '@/infra/worker-shutdown';
import { sharedProtection, pluginProtectionScope, SharedProtectionUnavailable, sendProtectionUnavailable } from '@/infra/shared-protection';
import { decryptPluginConfig, redactPluginText } from '@/core/extensions/shared/config-crypto';
import { pluginSigningError } from './plugin-signing-policy';
import { encodePaymentWebhook } from './payment-webhook-wire';
import { notificationReceiptOutputLimitError } from './notification-receipt-output';
import { pluginPageAdmission } from '@/core/plugin-pages/origin-policy';

// ============================================================================
// Constants
// ============================================================================

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (!value) return {};
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Request timeout in milliseconds (30 seconds) */
const REQUEST_TIMEOUT_MS = 30000;

/**
 * Budget of the runtime setup.
 *
 * The setup loads the entry module and registers the plugin; both steps have
 * their own budget, so the setup gets their sum plus a small margin. The
 * budget of the invocation starts once the setup succeeded, so a slow cold
 * start never takes the budget of the first call away from a healthy plugin.
 */
const PLUGIN_SETUP_TIMEOUT_MS = PLUGIN_MODULE_LOAD_TIMEOUT_MS + PLUGIN_REGISTER_TIMEOUT_MS + 1000;

/** Bound of the close of a candidate runtime instance (2 seconds) */
const PLUGIN_CANDIDATE_CLOSE_TIMEOUT_MS = 2000;

/**
 * Validation patterns per EXTENSIONS_IMPLEMENTATION.md
 * CRITICAL: These must match utils.ts validateSlugFormat() and validateInstanceKeyFormat()
 */
const SLUG_REGEX = /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/;  // 2-32 chars, start with letter, end with letter/digit
const INSTANCE_KEY_REGEX = /^[a-z0-9-]{1,32}$/;        // 1-32 chars, lowercase letters/numbers/hyphens only

/** Valid caller values for audit logging */
type CallerType = 'shop' | 'admin' | 'api-internal' | 'unknown';

/**
 * Header security strategy per EXTENSIONS_BLUEPRINT.md:
 * Strip ALL headers with these prefixes to prevent spoofing, then re-inject trusted values
 */
const FORBIDDEN_HEADER_PREFIXES = [
  'x-plugin-',
  'x-installation-',
  'x-user-',
  'x-platform-',
  'x-caller',        // Single header, not a prefix
  'x-request-id',    // Single header, not a prefix
  'x-locale',        // Single header, not a prefix
];

export type { PluginGatewayErrorCode } from '@/core/extensions/runtime/contract-errors';
export { ContractCallError, PluginGatewayError } from '@/core/extensions/runtime/contract-errors';
export type { PluginContractVersion } from '@/core/extensions/runtime/contract-versions';

type InternalRuntime = {
  taskHandlers: ReadonlyMap<string, { handler: Parameters<PluginTasks['handle']>[2]; options: TaskHandlerOptions }>;
  app: FastifyInstance;
  manifest: PluginManifest;
  zipHash: string;
  createdAt: Date;
  installationId: string;
  protectionGeneration: bigint;
  config: Record<string, unknown>;
  handlers: ReadonlyMap<string, PluginEventHandler>;
  references: number;
  retired: boolean;
  closing?: Promise<void>;
};

/** Context for a gateway request (resolved from query params) */
interface GatewayContext {
  slug: string;
  zipHash: string;
  installationId: string;
  protectionGeneration: bigint;
  instanceKey: string;
  config: Record<string, unknown>;
}

interface GatewayResolutionOptions {
  requireEnabled?: boolean;
}

/** Audit log entry structure */
/**
 * Plugin Gateway Audit Log Structure
 *
 * Fixed format per EXTENSIONS_BLUEPRINT.md Phase C requirements:
 * - Every plugin call must log: caller, installationId, latencyMs, statusCode
 * - Structured JSON format for easy parsing and analysis
 */
interface GatewayAuditLog {
  /** ISO 8601 timestamp */
  timestamp: string;
  /** Plugin installation ID (instance identifier) */
  installationId?: string;
  /** Core route template */
  route?: string;
  /** HTTP method */
  method: string;
  /** HTTP status code */
  statusCode: number;
  /** Request duration in milliseconds */
  latencyMs: number;
  /** Caller type. */
  caller: CallerType;
  /** Unique request ID (UUID v4) */
  requestId: string;
}

const internalRuntimes = new Map<string, InternalRuntime>();
const contractInvocations = new Map<symbol, { kind: string; id: string; installationId: string; promise: Promise<unknown> }>();
export function unsettledContractInvocations() {
  return [...contractInvocations.values()].map(({ kind, id, installationId }) => ({ kind, id, installationId }));
}
export async function drainContractInvocations(): Promise<void> {
  while (contractInvocations.size) await Promise.allSettled([...contractInvocations.values()].map(item => item.promise));
}

function holdRuntime(runtime: InternalRuntime): InternalRuntime {
  runtime.references++;
  return runtime;
}

function closeRetiredRuntime(runtime: InternalRuntime): Promise<void> {
  if (!runtime.closing) runtime.closing = runtime.app.close();
  return runtime.closing;
}

async function releaseRuntime(runtime: InternalRuntime): Promise<void> {
  runtime.references--;
  if (runtime.retired && runtime.references === 0) await closeRetiredRuntime(runtime);
}

/**
 * Await the runtime setup under the deadline of the setup.
 *
 * A setup that loses the race releases the runtime it creates once it arrives,
 * so an abandoned setup never leaves a runtime behind.
 */
async function setupRuntimeWithinDeadline(
  setup: Promise<InternalRuntime>,
  deadline: Promise<never>,
): Promise<InternalRuntime> {
  let abandoned = false;
  const guarded = setup.then((created) => {
    if (abandoned) void releaseRuntime(created).catch(() => undefined);
    return created;
  });
  try {
    return await Promise.race([guarded, deadline]);
  } catch (error) {
    abandoned = true;
    throw error;
  }
}

/**
 * Close a candidate runtime instance.
 *
 * The close is idempotent and never replaces the failure that caused it: a
 * failing close is recorded and the original error keeps its place. The close
 * is bounded, so a plugin that blocks its shutdown cannot hold the caller.
 */
async function closeCandidateApp(app: FastifyInstance, slug: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      app.close(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Candidate runtime close timed out')), PLUGIN_CANDIDATE_CLOSE_TIMEOUT_MS);
        timer.unref?.();
      }),
    ]);
  } catch (error) {
    console.error(JSON.stringify({
      event: 'plugin_candidate_close_failed',
      slug,
      reason: error instanceof Error ? error.name : 'unknown',
    }));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function retireRuntime(runtime: InternalRuntime): Promise<void> {
  runtime.retired = true;
  if (runtime.references === 0) await closeRetiredRuntime(runtime);
}

export function getPluginRuntimeState(): { loaded: number } {
  return { loaded: internalRuntimes.size };
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Generate a unique request ID (UUID v4 format per EXTENSIONS_IMPLEMENTATION.md)
 */
function generateRequestId(): string {
  return randomUUID();
}

/**
 * Log audit entry for gateway requests
 * Use fastify logger instead of console.log for unified logging
 */
function logAudit(entry: GatewayAuditLog, fastify?: FastifyInstance): void {
  const logData = {
    type: 'plugin_gateway_audit',
    ...entry,
  };

  if (fastify?.log) {
    fastify.log.info(logData);
  } else {
    // Fallback to console if fastify not available
    console.log(JSON.stringify(logData));
  }
}

async function readPluginManifest(plugin: PluginInstall): Promise<PluginManifest> {
  try {
    const signingError = pluginSigningError(plugin);
    if (signingError) throw new PluginPackageResolutionError(
      signingError.code as 'PLUGIN_REINSTALL_REQUIRED' | 'PLUGIN_TEST_SIGNING_DISABLED', 503, plugin.slug,
    );
    readStoredPluginManifest(plugin);
    const pluginPackage = await resolveCurrentPluginPackage(plugin.slug, plugin.zipHash || undefined);
    const packageManifest: unknown = JSON.parse(await pluginPackage.readText('manifest.json'));
    const issues = getPluginManifestIssues(packageManifest);
    if (issues.length > 0 || !isPluginManifest(packageManifest)) {
      throw new PluginGatewayError(`Invalid manifest.json for plugin "${plugin.slug}"`, 'PLUGIN_INVALID_MANIFEST', 400);
    }
    if (packageManifest.slug !== plugin.slug || packageManifest.version !== plugin.version) {
      throw new PluginGatewayError(
        `Package manifest for plugin "${plugin.slug}" must match the installed slug and version`,
        'PLUGIN_MANIFEST_MISMATCH',
        400,
      );
    }
    return packageManifest;
  } catch (error) {
    await recordPluginFailure(plugin.slug, error, 'manifest');
    throw error;
  }
}

/**
 * Sanitize headers for forwarding
 * Strips forbidden headers (prefix-based) and connection-specific headers
 * Per EXTENSIONS_BLUEPRINT.md: strip ALL x-plugin-*, x-installation-*, x-user-*, x-platform-* headers
 */
function sanitizeForwardHeaders(headers: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = {};

  // Copy all headers except forbidden ones
  for (const [key, value] of Object.entries(headers)) {
    const lowerKey = key.toLowerCase();

    // Skip connection-specific headers
    if (['host', 'content-length', 'connection', 'transfer-encoding', 'authorization', 'cookie'].includes(lowerKey)) {
      continue;
    }

    // Skip headers matching forbidden prefixes
    let isForbidden = false;
    for (const prefix of FORBIDDEN_HEADER_PREFIXES) {
      if (lowerKey.startsWith(prefix) || lowerKey === prefix) {
        isForbidden = true;
        break;
      }
    }

    if (!isForbidden) {
      result[key] = value;
    }
  }

  return result;
}

/**
 * Extract locale from request headers (Accept-Language)
 * Returns first language tag or empty string
 */
function extractLocale(request: FastifyRequest): string {
  const acceptLanguageHeader = request.headers['accept-language'];
  const acceptLanguage = (Array.isArray(acceptLanguageHeader) ? acceptLanguageHeader[0] : acceptLanguageHeader || '').trim();

  if (!acceptLanguage) {
    return '';
  }

  // Parse first language tag from "en-US,en;q=0.9,zh-CN;q=0.8"
  const firstLang = acceptLanguage.split(',')[0]?.split(';')[0]?.trim();
  return firstLang || '';
}

function getHeaderValue(request: FastifyRequest, key: string): string {
  const raw = request.headers[key];
  if (Array.isArray(raw)) return String(raw[0] || '').trim();
  if (raw === undefined || raw === null) return '';
  return String(raw).trim();
}

function resolvePlatformApiBaseUrl(): string {
  return process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api/v1';
}

/**
 * Inject platform headers into outgoing request
 * Per EXTENSIONS_IMPLEMENTATION.md minimal set:
 * - x-plugin-slug, x-installation-id, x-installation-key
 * - x-platform-id, x-user-id, x-user-role
 * - x-request-id, x-locale (optional), x-caller
 *
 * CRITICAL: Anonymous user MUST have x-user-id="" (empty string, NOT "anonymous")
 */
function injectPlatformHeaders(
  headers: Record<string, any>,
  ctx: GatewayContext,
  requestId: string,
  request: FastifyRequest,
  caller: CallerType
): Record<string, any> {
  // Extract user info from request (if authenticated)
  const user = (request as any).user;
  const userId = user?.id || user?.userId || '';  // FIXED: Anonymous must be empty string, not 'anonymous'
  const userRole = user?.role || 'guest';

  // Platform ID: fixed value for single-store deployments
  const platformId = process.env.PLATFORM_ID || 'single-store';

  // Extract locale from request
  const locale = extractLocale(request);
  const platformApiBaseUrl = resolvePlatformApiBaseUrl();

  return {
    ...headers,
    'x-plugin-slug': ctx.slug,
    'x-installation-id': ctx.installationId,
    'x-installation-key': ctx.instanceKey,
    'x-user-id': userId,           // FIXED: Anonymous = "" (empty string)
    'x-user-role': userRole,
    'x-user-email': request[pluginPageAdmission] ? user?.email || '' : '',
    'x-plugin-page-id': request[pluginPageAdmission]?.pageId || '',
    'x-request-id': requestId,
    'x-platform-id': platformId,
    'x-platform-version': process.env.PLATFORM_VERSION || '1.0.0',
    'x-platform-api-base-url': platformApiBaseUrl,
    'x-locale': locale,            // NEW: Added x-locale support
    'x-caller': caller,
  };
}

/**
 * Infer caller from request
 *
 * Priority order (SECURITY FIX: x-caller header is NO LONGER trusted from inbound requests):
 * 1. Referer header (URL-based detection)
 * 2. Origin header (for CORS requests)
 * 3. Host header + port detection
 * 4. User-Agent (least reliable)
 * 5. Fallback to 'unknown'
 *
 * Only platform-inferred caller is injected via injectPlatformHeaders.
 */
function inferCaller(request: FastifyRequest): CallerType {
  // SECURITY FIX: Do NOT trust inbound x-caller header
  // It is stripped by sanitizeForwardHeaders and only re-injected with platform-inferred value

  // Fallback 1: Detect from Referer (most reliable for browser requests)
  const refererHeader = request.headers.referer || request.headers.referrer;
  const referer = (Array.isArray(refererHeader) ? refererHeader[0] : refererHeader || '').toLowerCase();

  // More precise referer detection:
  // - Check for /admin/ path (Admin app)
  // - Check for the Admin application origin
  // - Check for port numbers (e.g., :3001 for admin, :3000 for shop)
  if (referer) {
    try {
      const refererUrl = new URL(referer);

      // Check pathname for admin/shop segments
      if (refererUrl.pathname.startsWith('/admin') || refererUrl.pathname.includes('/admin/')) {
        return 'admin';
      }

      // Check hostname for admin subdomain
      if (refererUrl.hostname.startsWith('admin.')) {
        return 'admin';
      }

      // Check port (commonly: 3000=shop, 3001=admin in dev)
      if (refererUrl.port === '3001') {
        return 'admin';
      }
      if (refererUrl.port === '3000') {
        return 'shop';
      }

      // Default to shop for other referers (most likely shop frontend)
      return 'shop';
    } catch {
      // Invalid URL, continue to next fallback
    }
  }

  // Fallback 2: Check Origin header (for CORS requests)
  const originHeader = request.headers.origin;
  const origin = (Array.isArray(originHeader) ? originHeader[0] : originHeader || '').toLowerCase();
  if (origin) {
    try {
      const originUrl = new URL(origin);
      if (originUrl.hostname.startsWith('admin.')) {
        return 'admin';
      }
      if (originUrl.port === '3001') {
        return 'admin';
      }
      if (originUrl.port === '3000') {
        return 'shop';
      }
    } catch {
      // Invalid URL
    }
  }

  // Fallback 3: User-Agent (least reliable)
  const userAgentHeader = request.headers['user-agent'];
  const userAgent = (Array.isArray(userAgentHeader) ? userAgentHeader[0] : userAgentHeader || '').toLowerCase();
  if (userAgent.includes('admin')) return 'admin';
  if (userAgent.includes('shop')) return 'shop';

  // Final fallback: unknown
  return 'unknown';
}

/**
 * Resolve gateway context from request
 * Determines which instance to route to based on query params
 */
async function resolveGatewayContext(
  slug: string,
  request: FastifyRequest,
  options?: GatewayResolutionOptions
): Promise<GatewayContext> {
  // Validate slug format (must be done BEFORE any processing)
  if (!SLUG_REGEX.test(slug)) {
    throw new PluginGatewayError(
      `Invalid slug format: "${slug}". Must match ^[a-z][a-z0-9-]{0,30}[a-z0-9]$`,
      'INVALID_SLUG',
      400
    );
  }

  // CRITICAL: Check if plugin package is soft-deleted (treat as NOT_FOUND)
  const pluginPackage = await getPluginPackage(slug);
  if (!pluginPackage) {
    // getPluginPackage already filters deletedAt=null, so null means not found or deleted
    throw new PluginGatewayError(
      `Plugin "${slug}" not found`,
      'PLUGIN_NOT_FOUND',
      404
    );
  }
  const signingError = pluginSigningError(pluginPackage);
  if (signingError) throw new PluginGatewayError(signingError.message, signingError.code as PluginGatewayErrorCode, 503);

  const query = request.query as Record<string, string | undefined>;

  // Priority: installationId > installation (instanceKey) > default
  const admission = request[pluginPageAdmission];
  if (admission && ((query.installationId && query.installationId !== admission.installationId) || query.installation)) {
    throw new ApiError('FORBIDDEN');
  }
  const installationId = admission?.installationId ?? query.installationId;
  const instanceKeyParam = query.installation;

  // Validate instanceKey format if provided
  if (instanceKeyParam && !INSTANCE_KEY_REGEX.test(instanceKeyParam)) {
    throw new PluginGatewayError(
      `Invalid instance key format: "${instanceKeyParam}". Must match ^[a-z0-9-]{1,32}$`,
      'INVALID_INSTANCE_KEY',
      400
    );
  }

  let instance;

  if (installationId) {
    // Lookup by installationId
    instance = await getInstanceById(installationId);
    if (!instance || instance.pluginSlug !== slug) {
      throw new PluginGatewayError(
        `Installation "${installationId}" not found for plugin "${slug}"`,
        'INSTANCE_NOT_FOUND',
        404
      );
    }
  } else if (instanceKeyParam) {
    // Lookup by instanceKey
    instance = await getInstanceByKey(slug, instanceKeyParam);
    if (!instance) {
      throw new PluginGatewayError(
        `Instance "${instanceKeyParam}" not found for plugin "${slug}"`,
        'INSTANCE_NOT_FOUND',
        404
      );
    }
  } else {
    // Default instance
    instance = await getDefaultInstance(slug);
    if (!instance) {
      throw new PluginGatewayError(
        `Default instance not found for plugin "${slug}"`,
        'INSTANCE_NOT_FOUND',
        404
      );
    }
  }

  const requireEnabled = options?.requireEnabled !== false;

  // Check if instance is enabled
  if (requireEnabled && !instance.enabled) {
    throw new PluginGatewayError(
      `Instance "${instance.instanceKey}" of plugin "${slug}" is disabled`,
      'PLUGIN_DISABLED',
      503
    );
  }

  // Check if soft-deleted
  if (instance.deletedAt) {
    throw new PluginGatewayError(
      `Instance "${instance.instanceKey}" of plugin "${slug}" has been deleted`,
      'INSTANCE_NOT_FOUND',
      404
    );
  }

  if (admission && (admission.slug !== slug || admission.zipHash !== pluginPackage.zipHash
    || admission.generation !== instance.protectionGeneration.toString())) throw new ApiError('INVALID_TOKEN');

  // Parse config
  const config = decryptPluginConfig(readStoredPluginManifest(pluginPackage), parseJsonObject(instance.configJson));

  return {
    slug,
    zipHash: pluginPackage.zipHash || '',
    installationId: instance.id,
    protectionGeneration: instance.protectionGeneration,
    instanceKey: instance.instanceKey,
    config,
  };
}

function getQueryStringFromRawUrl(rawUrl: string | undefined): string {
  if (!rawUrl) return '';
  const idx = rawUrl.indexOf('?');
  return idx >= 0 ? rawUrl.slice(idx) : '';
}

function toForwardUrl(pathPart: string, query: string): string {
  const normalized = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  return `${normalized}${query}`;
}

/**
 * Ensure internal runtime exists for a specific installation
 * Key is now installationId (not slug) to support multi-instance
 *
 * Recreates the CommonJS runtime when its version or configuration changes.
 */
async function ensureInternalRuntime(
  slug: string,
  manifest: PluginManifest,
  ctx: GatewayContext,
  hold = false,
): Promise<InternalRuntime> {
  const plugin = await getPluginPackage(slug);
  // Never use the trust decision for a newer package to admit an older cached runtime.
  if (!plugin?.zipHash || plugin.zipHash !== ctx.zipHash) {
    throw new PluginPackageResolutionError('PLUGIN_PACKAGE_UNAVAILABLE', 503, slug);
  }
  const signingError = pluginSigningError(plugin);
  if (signingError) throw new PluginGatewayError(signingError.message, signingError.code as PluginGatewayErrorCode, 503);
  const runtimeKey = ctx.installationId;
  const existing = internalRuntimes.get(runtimeKey);

  // Check if existing runtime has same config (simple JSON comparison)
  if (existing) {
    const configChanged = JSON.stringify(existing.config) !== JSON.stringify(ctx.config);
    if (!configChanged && existing.zipHash === ctx.zipHash && existing.protectionGeneration === ctx.protectionGeneration) {
      return hold ? holdRuntime(existing) : existing;
    }
    // Config or version changed - need to recreate runtime
    // TWO-PHASE COMMIT: Create candidate first, only swap if successful
  }

  // CRITICAL: Validate API version compatibility before loading plugin
  try {
    validatePluginCompatibility(manifest);
  } catch (error: any) {
    if (error instanceof PluginLoaderError) {
      throw new PluginGatewayError(
        error.message,
        'PLUGIN_LOAD_FAILED',
        400
      );
    }
    throw error;
  }

  const entryModule = manifest.entryModule || 'server/index.js';
  const pluginPackage = await resolveCurrentPluginPackage(slug, ctx.zipHash);
  if (!await pluginPackage.exists(entryModule)) {
    throw new PluginGatewayError(`Plugin entry module not found: ${entryModule}`, 'PLUGIN_LOAD_FAILED', 400);
  }
  const entryPath = pluginPackage.getEntryPath(entryModule);

  let candidateApp: FastifyInstance | undefined;
  let candidateHandedOver = false;
  try {
    const mod = await loadPluginEntryModule(entryPath, { version: manifest.version });
    const pluginEntry = (mod as any).default || mod;
    if (!isContractV1Runtime(pluginEntry)) {
      throw new Error('Plugin entry module must export an object with register(ctx)');
    }

    // Phase 1: Create candidate runtime (new Fastify instance)
    candidateApp = Fastify({ logger: false });
    const config = ctx.config || {};
    
    // Phase 2: Register and ready (may fail here)
    const serviceSchemas = await readServiceSchemas(pluginPackage, manifest);
    const registration = await registerContractV1Runtime(candidateApp, pluginEntry, {
      slug,
      installationId: ctx.installationId,
      version: manifest.version,
      generation: ctx.protectionGeneration,
      zipHash: ctx.zipHash,
      config,
      configSchema: manifest.configSchema,
      declaredContracts: manifest.contracts || [],
      subscriptions: manifest.subscriptions || [],
      tasks: manifest.tasks || [],
      declaredServices: manifest.services || [],
      serviceSchemas,
      callService: (request: PluginServiceCall) => callService({
        installationId: ctx.installationId,
        slug,
        version: manifest.version,
        principal: currentTaskPrincipal(),
        requestId: randomUUID(),
        dependencies: manifest.serviceDependencies || [],
      }, request),
      listPaidOrders: (request) => listPaidOrders(ctx.installationId, request),
      getVariants: request => getPurchasableVariants(ctx.installationId, request),
      customers: {
        lookup: request => readPluginCustomers(ctx.installationId, request),
        search: request => readPluginCustomers(ctx.installationId, request),
      },
    });
    await candidateApp.ready();

    // Phase 3: Candidate succeeded - create runtime object
    const newRuntime: InternalRuntime = {
      app: candidateApp,
      taskHandlers: registration.taskHandlers,
      manifest,
      zipHash: ctx.zipHash,
      createdAt: new Date(),
      installationId: ctx.installationId,
      config: ctx.config,
      protectionGeneration: ctx.protectionGeneration,
      handlers: registration.handlers,
      references: 0,
      retired: false,
    };

    // Phase 4: Swap - replace old runtime in map
    internalRuntimes.set(runtimeKey, newRuntime);
    candidateHandedOver = true;
    registration.publish();
    if (hold) holdRuntime(newRuntime);

    // Phase 5: Close old runtime AFTER swap (ensures zero-downtime)
    if (existing) {
      try {
        await retireRuntime(existing);
      } catch (closeError) {
        // Log but don't fail - new runtime is already active
        console.warn(`Failed to close old runtime for ${runtimeKey}:`, redactPluginText(String(closeError), ctx.config, manifest));
      }
    }

    return newRuntime;
  } catch (error: any) {
    // A candidate that never became the active runtime must not leak its instance.
    if (candidateApp && !candidateHandedOver) await closeCandidateApp(candidateApp, slug);
    if (error instanceof ApiError && ['PLUGIN_MIGRATION_LEGACY_FORMAT','PLUGIN_TASK_DECLARATION_INVALID','PLUGIN_TASK_LIMIT_CONFLICT'].includes(error.code)) throw error;
    await recordPluginFailure(slug, error, 'load', ctx.installationId, { config: ctx.config, manifest });
    // A contract error keeps its own code so that the caller can count it as a plugin failure,
    // but its message is redacted like the message of every other load failure.
    if (error instanceof ContractCallError) {
      throw new ContractCallError(error.code, redactPluginText(error.message, ctx.config, manifest));
    }
    // Candidate failed: old runtime (if exists) remains in map and continues serving
    throw new PluginGatewayError(
      redactPluginText(`Failed to load plugin "${slug}" for instance "${ctx.instanceKey}": ${error?.message || 'Unknown error'}`, ctx.config, manifest),
      'PLUGIN_LOAD_FAILED',
      400
    );
  }
}

/**
 * Drop internal runtime for a specific installation
 * Should be called when instance is disabled/deleted or config changes
 */
export async function dropInternalRuntime(installationId: string): Promise<boolean> {
  const existing = internalRuntimes.get(installationId);
  if (existing) {
    internalRuntimes.delete(installationId);
    clearContractV1EventHandlers(installationId);
    try {
      await retireRuntime(existing);
    } catch {
      // Ignore close errors
    }
    return true;
  }
  return false;
}

const contractMethods = { refund: refundV1Methods, payment: paymentV2Methods, shipping: shippingV1Methods, tax: taxV1Methods, fulfillment: fulfillmentV1Methods, digitalDelivery: digitalDeliveryV1Methods, notification: notificationV3Methods, identity: identityV1Methods, attribution: attributionV1Methods, promotion: promotionV1Methods } as const;

function isValidTaxResult(input: unknown, output: unknown): boolean {
  if (!input || typeof input !== 'object' || !output || typeof output !== 'object') return false;
  const inputLines = (input as { lines?: Array<{ lineId: string }> }).lines;
  const result = output as { lines?: Array<{ lineId: string; taxMinor: number }>; shippingTaxMinor?: number; totalTaxMinor?: number };
  if (!Array.isArray(inputLines) || !Array.isArray(result.lines) || result.shippingTaxMinor === undefined || result.totalTaxMinor === undefined) return false;
  if (result.shippingTaxMinor < 0 || result.totalTaxMinor < 0 || result.lines.some((line) => line.taxMinor < 0)) return false;
  if (new Set(result.lines.map((line) => line.lineId)).size !== inputLines.length || !inputLines.every((line) => result.lines!.some((resultLine) => resultLine.lineId === line.lineId))) return false;
  return result.totalTaxMinor === result.shippingTaxMinor + result.lines.reduce((sum, line) => sum + line.taxMinor, 0);
}

type ContractInvocationLabel = { kind: string; id: string; expectedProvider?: { installationId: string; generation: bigint; zipHash?: string } };

/** Tax uses the ordinary, schema-validated capability transport. */
export function callContract<M extends TaxV1Method>(
  slug: string,
  contractName: 'tax',
  version: PluginContractVersion<'tax'>,
  method: M,
  input: NoInfer<TaxV1Input<M>>,
  invocationLabel?: ContractInvocationLabel,
  timing?: CheckoutStageObserver,
): Promise<TaxV1Output<M>>;
export function callContract<C extends Exclude<PluginContractName, 'tax' | 'digitalDelivery'>>(
  slug: string,
  contractName: C,
  version: PluginContractVersion<C>,
  method: string,
  input: unknown,
  invocationLabel?: ContractInvocationLabel,
  timing?: CheckoutStageObserver,
): Promise<unknown>;
export function callContract(
  slug: string,
  contractKey: ContractName,
  contractVersion: number,
  method: string,
  input: unknown,
  invocationLabel?: ContractInvocationLabel,
  timing?: CheckoutStageObserver,
): Promise<unknown> {
  return invokeContract(slug, contractKey, contractVersion, method, input, invocationLabel, timing);
}

export async function callDigitalDelivery(
  slug: string, provider: { generation: bigint; zipHash: string }, input: DigitalDeliveryAdmission,
): Promise<DigitalDeliveryV1Output> {
  const admission = reserveDigitalDelivery(input, provider.generation);
  const { capability, requestId, installationId } = admission.input.authorization;
  return await invokeContract(slug, 'digitalDelivery', PLUGIN_CONTRACT_VERSIONS.digitalDelivery, capability, undefined,
    { kind: 'digital-delivery', id: requestId, expectedProvider: { installationId, ...provider } },
    undefined, admission) as DigitalDeliveryV1Output;
}

async function invokeContract(
  slug: string, contractKey: ContractName, contractVersion: number, method: string, input: unknown,
  invocationLabel?: ContractInvocationLabel, timing?: CheckoutStageObserver,
  delivery?: ReturnType<typeof reserveDigitalDelivery>,
): Promise<unknown> {
  if ((contractKey === 'digitalDelivery') !== Boolean(delivery)) {
    throw new ContractCallError('CONTRACT_CALL_FAILED', 'Digital delivery requires Core admission');
  }
  if (!Object.hasOwn(contractMethods, contractKey) || contractVersion !== PLUGIN_CONTRACT_VERSIONS[contractKey]
    || !Object.hasOwn(contractMethods[contractKey], method)) {
    throw new ContractCallError('CONTRACT_CALL_FAILED', `Unsupported contract ${contractKey} v${contractVersion}/${method}`);
  }
  await timeCheckoutStage(timing, 'migration-preflight', () => assertPluginNotPaused(slug));
  if (contractKey === 'tax') {
    const parsed = taxV1Methods[method as TaxV1Method].input.safeParse(input);
    if (!parsed.success) throw new ContractCallError('VALIDATION_ERROR', 'Tax contract input is invalid');
    input = parsed.data;
  }
  try {
    await timeCheckoutStage(timing, 'runtime-registry', () => ensurePluginRegistryFresh(slug));
  } catch (error) {
    await recordPluginFailure(slug, error, 'contract');
    if (error instanceof PluginPackageResolutionError) throw new ContractCallError(error.code, error.message);
    if (error instanceof PluginGatewayError) throw contractGatewayError(error);
    throw error;
  }
  const pkg = await timeCheckoutStage(timing, 'runtime-package', () => getPluginPackage(slug));
  const instance = await timeCheckoutStage(timing, 'runtime-installation', () => getDefaultInstance(slug));
  if (!pkg || !instance) throw new ContractCallError('PLUGIN_NOT_FOUND', `Plugin ${slug} is not installed`);
  if (!instance.enabled || instance.deletedAt || (delivery && instance.taskDependencyUnavailable)) throw new ContractCallError('PLUGIN_DISABLED', `Plugin ${slug} is not enabled`);
  const expected = invocationLabel?.expectedProvider;
  if (expected && (instance.id !== expected.installationId || instance.protectionGeneration !== expected.generation
    || (expected.zipHash !== undefined && expected.zipHash !== pkg.zipHash))) {
    throw new ContractCallError('PLUGIN_DISABLED', 'Provider identity changed after the execution was reserved');
  }
  const signingError = pluginSigningError(pkg);
  if (signingError) throw new ContractCallError(signingError.code as 'PLUGIN_REINSTALL_REQUIRED' | 'PLUGIN_TEST_SIGNING_DISABLED', signingError.message);
  let manifest: PluginManifest;
  try { manifest = await readPluginManifest(pkg); } catch (error) {
    await recordPluginFailure(slug, error, 'contract');
    if (error instanceof PluginPackageResolutionError) throw new ContractCallError(error.code, error.message);
    if (error instanceof PluginGatewayError) throw contractGatewayError(error);
    if (error instanceof SyntaxError) throw new ContractCallError('CONTRACT_CALL_FAILED', `Plugin ${slug} manifest is invalid`);
    throw error;
  }
  if (!manifest.contracts?.some((declaration) => declaration.name === contractKey && declaration.version === contractVersion)) throw new ContractCallError('CONTRACT_CALL_FAILED', `Plugin ${slug} does not declare ${contractKey} v${contractVersion}`);
  if (delivery) validatePluginCompatibility(manifest);
  const permit = await sharedProtection.breaker(pluginProtectionScope(instance.id, instance.protectionGeneration));
  if (!permit) throw new ContractCallError('PLUGIN_CIRCUIT_OPEN', `Plugin ${slug} circuit breaker is open`);
  const config = decryptPluginConfig(manifest, parseJsonObject(instance.configJson));
  let runtime: InternalRuntime | undefined;
  let injected = false;
  try {
    // The runtime setup has its own budget: a slow load must not take the
    // budget of the call away from a healthy plugin.
    let setupTimeout: NodeJS.Timeout | undefined;
    const setupDeadline = new Promise<never>((_, reject) => {
      setupTimeout = setTimeout(() => reject(new ContractCallError('PLUGIN_TIMEOUT', 'Plugin runtime setup timed out')), PLUGIN_SETUP_TIMEOUT_MS);
    });
    try {
      runtime = await setupRuntimeWithinDeadline(ensureInternalRuntime(slug, manifest, { slug, zipHash: pkg.zipHash || '', installationId: instance.id, protectionGeneration: instance.protectionGeneration, instanceKey: instance.instanceKey, config }, true), setupDeadline);
    } catch (error) {
      // The setup failed: the plugin is at fault, so the failure is recorded and counted.
      await recordPluginFailure(slug, error, 'contract', instance.id);
      await sharedProtection.result(permit, false);
      if (error instanceof PluginPackageResolutionError) throw new ContractCallError(error.code, error.message);
      if (error instanceof PluginGatewayError) throw contractGatewayError(error);
      throw error;
    } finally {
      if (setupTimeout) clearTimeout(setupTimeout);
    }
    const activeRuntime = runtime;
    const databaseAbort = new AbortController();
    let timeout: NodeJS.Timeout | undefined;
    // The budget of the call starts once the setup succeeded.
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        databaseAbort.abort();
        observeWorkerShutdownForTest('contract-timeout', invocationLabel ?? { kind: `contract-${contractKey}`, id: instance.id });
        reject(new ContractCallError('PLUGIN_TIMEOUT', 'Contract call timed out'));
      }, pluginDatabaseLimit('invocationMs', getPluginTimeoutMs()));
    });
    try {
      const latest = await timeCheckoutStage(timing, 'runtime-reauthorize', () => prisma.pluginInstallation.findUnique({ where: { id: instance.id } }));
      if (!latest?.enabled || latest.deletedAt || latest.protectionGeneration !== instance.protectionGeneration || (delivery && latest.taskDependencyUnavailable)) {
        throw new ContractCallError('PLUGIN_DISABLED', 'Plugin is disabled');
      }
      const webhook = (contractKey === 'payment' || contractKey === 'refund') && method === 'handleWebhook';
      const url = `/__contracts/${contractKey}/v${contractVersion}/${method}`;
      const invocation = withPluginMigrationGate(slug, () => withPluginDatabaseInvocation(slug, instance.id, () => timeCheckoutStage(timing, 'provider-execution', () =>
        delivery
          ? withDigitalDeliveryInvocation(delivery, async () => activeRuntime.app.inject({ method: 'POST', url }), databaseAbort.signal)
          : activeRuntime.app.inject({ method: 'POST', url, payload: webhook ? encodePaymentWebhook(input) : input as Record<string, unknown> })),
      databaseAbort.signal), timing);
      const invocationKey = Symbol();
      contractInvocations.set(invocationKey, { kind: invocationLabel?.kind ?? `contract-${contractKey}`, id: invocationLabel?.id ?? instance.id, installationId: instance.id, promise: invocation });
      void invocation.finally(() => contractInvocations.delete(invocationKey)).catch(() => undefined);
      injected = true;
      void invocation.finally(() => releaseRuntime(activeRuntime)).catch((error) => console.error('Failed to close retired plugin runtime', redactPluginText(String(error), config, manifest)));
      const response = await Promise.race([invocation, deadline]);
      if (response.statusCode >= 400) {
        if (webhook || delivery) throw new ContractCallError('PLUGIN_ERROR', `Contract route returned ${response.statusCode}`);
        let failureMessage = 'Plugin failure';
        try {
          const failure = response.json() as { error?: unknown };
          if (typeof failure.error === 'string') failureMessage = failure.error;
        } catch (error) {
          // The error body is not JSON: the call still fails, and the reason is
          // recorded without any part of the body.
          console.error(JSON.stringify({ event: 'plugin_contract_error_body_invalid', slug, reason: error instanceof Error ? error.name : 'unknown' }));
        }
        throw new ContractCallError('CONTRACT_CALL_FAILED', redactPluginText(`Contract route returned ${response.statusCode}: ${failureMessage}`, config, manifest));
      }
      let responseBody: unknown;
      if (webhook) {
        try { responseBody = response.json(); } catch { throw new ContractCallError('PLUGIN_ERROR', 'Contract response is not JSON'); }
      } else {
        // A body that is not JSON is a failure of the plugin, not a syntax error of the Core.
        try { responseBody = response.json(); } catch { throw new ContractCallError('CONTRACT_RESPONSE_INVALID', 'Contract response is not JSON'); }
      }
      const receiptLimitError = contractKey === 'notification' && method === 'verifyReceipt'
        ? notificationReceiptOutputLimitError(responseBody) : undefined;
      const parsed = receiptLimitError ? { success: false, error: receiptLimitError, data: undefined }
        : (contractMethods[contractKey][method as keyof typeof contractMethods[typeof contractKey]] as { output: { safeParse(value: unknown): { success: boolean; data?: unknown; error?: { message: string } } } }).output.safeParse(responseBody);
      if (!parsed.success || (contractKey === 'tax' && !isValidTaxResult(input, parsed.data))) {
        const error = new ContractCallError(webhook || delivery ? 'PLUGIN_ERROR' : 'CONTRACT_RESPONSE_INVALID',
          delivery ? 'Invalid digital delivery response' : `Invalid ${contractKey} v${contractVersion} ${method} response: ${parsed.success ? 'tax totals or lines are inconsistent' : parsed.error?.message}`);
        throw error;
      }
      await sharedProtection.result(permit, true);
      return parsed.data;
    } catch (error) {
      const failure = delivery && injected
        ? new ContractCallError(error instanceof ContractCallError && error.code === 'PLUGIN_TIMEOUT' ? 'PLUGIN_TIMEOUT' : 'PLUGIN_ERROR', 'Digital delivery invocation failed')
        : error;
      if ((failure instanceof ContractCallError || isPluginDatabaseError(failure) && ['PLUGIN_ERROR', 'PLUGIN_TIMEOUT'].includes(failure.code)) && injected) {
        await recordPluginFailure(slug, failure, 'contract', instance.id);
        await sharedProtection.result(permit, false);
      }
      throw failure;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  } finally {
    if (runtime && !injected) await releaseRuntime(runtime);
  }
}

registerPluginStateReset('internal-runtimes', async (slug, installationId) => {
  if (installationId) {
    await dropInternalRuntime(installationId);
    return;
  }

  const runtimeIds = [...internalRuntimes.entries()]
    .filter(([, runtime]) => runtime.manifest.slug === slug)
    .map(([runtimeId]) => runtimeId);
  await Promise.all(runtimeIds.map((runtimeId) => dropInternalRuntime(runtimeId)));
});

/**
 * The schema documents of the declared service methods. The files live in the
 * plugin's own package, so they are read from it and validated without
 * executing plugin code.
 */
async function readServiceSchemas(pluginPackage: { readText(relativePath: string): Promise<string> }, manifest: PluginManifest): Promise<Map<string, ServiceMethodSchemas>> {
  const schemas = new Map<string, ServiceMethodSchemas>();
  for (const declaration of manifest.services ?? []) {
    for (const method of declaration.methods) {
      const key = `${declaration.name}.v${declaration.version}.${method.name}`;
      let document: unknown;
      try {
        document = JSON.parse(await pluginPackage.readText(method.schema));
      } catch {
        throw new Error(`The service ${key} has an unreadable schema ${method.schema}`);
      }
      schemas.set(key, document as ServiceMethodSchemas);
    }
  }
  return schemas;
}

/**
 * The G4 service call: a consumer calls a provider's method through Core.
 *
 * The checks happen in order and every refusal stays on the Core arm of the
 * result. The provider's business rejection passes through unchanged, and only
 * the provider's own crash becomes a Core error. The provider is invoked
 * in-process through Core, never over HTTP and never through a queue.
 */
export async function callService(
  caller: {
    installationId: string; slug: string; version: string;
    principal: BoundPrincipal | null; requestId: string;
    dependencies: PluginServiceDependencyDeclaration[];
  },
  request: PluginServiceCall,
  options?: { depth?: number },
): Promise<ServiceResult<unknown>> {
  const depth = options?.depth ?? 0;
  if (depth >= SERVICE_CALL_MAX_DEPTH) {
    return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_INVALID', `A service call may not nest deeper than ${SERVICE_CALL_MAX_DEPTH}`);
  }
  const dependency = caller.dependencies.find(entry => entry.plugin === request.plugin
    && entry.service === request.service && entry.version === request.version
    && entry.methods.includes(request.method));
  if (!dependency) {
    return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_INVALID', `The plugin does not declare the service dependency ${request.plugin}/${request.service}.v${request.version}.${request.method}`);
  }
  if (typeof request.idempotencyKey !== 'string' || !request.idempotencyKey.trim()) {
    return serviceCoreError('PLUGIN_SERVICE_IDEMPOTENCY_REQUIRED', 'A service call needs an idempotency key');
  }

  const consumer = await prisma.pluginInstallation.findUnique({ where: { id: caller.installationId } });
  if (!consumer) return serviceCoreError('PLUGIN_SERVICE_PERMISSION_DENIED', 'The calling installation does not exist');
  const granted = parseJsonArray(consumer.grantedPermissions);
  const permission = servicePermission(request.plugin, request.service, request.version, request.method);
  if (!granted.includes(permission)) {
    return serviceCoreError('PLUGIN_SERVICE_PERMISSION_DENIED', `The method ${permission} is not granted to this plugin`);
  }

  const pkg = await getPluginPackage(request.plugin);
  const instance = await getDefaultInstance(request.plugin);
  if (!pkg || !instance) return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_UNAVAILABLE', `The provider ${request.plugin} is not installed`);
  if (!instance.enabled || instance.deletedAt) return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_UNAVAILABLE', `The provider ${request.plugin} is not enabled`);
  // The provider is only operational while the services it depends on are
  // available. The graph publishes that state on the installation.
  if (instance.taskDependencyUnavailable) return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_UNAVAILABLE', `The provider ${request.plugin} is not operational`);
  let providerManifest: PluginManifest;
  try {
    providerManifest = await readPluginManifest(pkg);
  } catch (error) {
    await recordPluginFailure(request.plugin, error, 'service', instance.id);
    return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_UNAVAILABLE', `The provider ${request.plugin} cannot be loaded`);
  }
  const declaration = providerManifest.services?.find(entry => entry.name === request.service && entry.version === request.version);
  const method = declaration?.methods.find(entry => entry.name === request.method);
  if (!declaration || !method) {
    return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_INVALID', `The provider ${request.plugin} does not declare ${request.service}.v${request.version}.${request.method}`);
  }
  const permit = await sharedProtection.breaker(pluginProtectionScope(instance.id, instance.protectionGeneration));
  if (!permit) return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_UNAVAILABLE', `The provider ${request.plugin} is not available`);
  let sampleRecorded = false;
  const recordProviderOutcome = async (success: boolean): Promise<void> => {
    if (sampleRecorded) return;
    sampleRecorded = true;
    try {
      await sharedProtection.result(permit, success);
    } catch (error) {
      if (!(error instanceof SharedProtectionUnavailable)) throw error;
      console.error(JSON.stringify({ event: 'plugin_service_breaker_record_failed', installationId: instance.id }));
    }
  };

  const config = decryptPluginConfig(providerManifest, parseJsonObject(instance.configJson));
  let runtime: InternalRuntime | undefined;
  try {
    runtime = await ensureInternalRuntime(request.plugin, providerManifest, {
      slug: request.plugin, zipHash: pkg.zipHash || '', installationId: instance.id,
      protectionGeneration: instance.protectionGeneration, instanceKey: instance.instanceKey, config,
    }, true);
  } catch (error) {
    await recordPluginFailure(request.plugin, error, 'service', instance.id);
    await recordProviderOutcome(false);
    return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_UNAVAILABLE', `The provider ${request.plugin} cannot be loaded`);
  }
  const activeRuntime = runtime;
  const registration = serviceRegistrationsOf(instance.id)?.get(serviceKey(request.service, request.version, request.method));
  if (!registration) {
    void releaseRuntime(activeRuntime);
    return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_INVALID', `The provider ${request.plugin} does not provide ${request.service}.v${request.version}.${request.method}`);
  }
  const size = validateServicePayloadSize(request.input);
  if (size.length) {
    void releaseRuntime(activeRuntime);
    return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_INVALID', size[0].message);
  }
  const inputIssues = validateServicePayload(registration.schemas.input, request.input);
  if (inputIssues.length) {
    void releaseRuntime(activeRuntime);
    return serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_INVALID', 'The call input does not match the declared schema');
  }

  const timeoutMs = Math.min(
    Math.max(typeof request.timeoutMs === 'number' ? Math.trunc(request.timeoutMs) : SERVICE_CALL_DEFAULT_TIMEOUT_MS, SERVICE_CALL_MIN_TIMEOUT_MS),
    SERVICE_CALL_MAX_TIMEOUT_MS,
  );

  // A method that requires an idempotent outcome is recorded before the
  // provider is invoked. The ledger decides whether this call is a first
  // execution, a replay of a settled outcome, a reconciliation of an unknown
  // outcome, or a refusal.
  let handle: ServiceCallHandle | undefined;
  if (method.idempotencyRequired) {
    // The principal is checked before the call is recorded: a principal that
    // is no longer allowed must not occupy the ledger row of the call.
    const principalRefusal = await servicePrincipalRefusal(caller.principal, caller.installationId);
    if (principalRefusal) {
      void releaseRuntime(activeRuntime);
      return principalRefusal;
    }
    const claim = await claimServiceCall({
      callerInstallationId: caller.installationId,
      callerSlug: caller.slug,
      providerInstallationId: instance.id,
      providerSlug: request.plugin,
      service: request.service,
      version: request.version,
      method: request.method,
      idempotencyKey: request.idempotencyKey,
      input: request.input,
      callerGeneration: consumer.protectionGeneration,
      providerGeneration: instance.protectionGeneration,
      principalType: caller.principal?.type ?? null,
      principalId: caller.principal?.id ?? null,
      timeoutMs,
    });
    if (claim.kind === 'conflict') {
      void releaseRuntime(activeRuntime);
      return serviceCoreError('PLUGIN_SERVICE_IDEMPOTENCY_CONFLICT', `The idempotency key of ${permission} was already used with a different input`, {
        originalCallId: claim.row.id,
      });
    }
    if (claim.kind === 'in-progress') {
      void releaseRuntime(activeRuntime);
      return serviceCoreError('PLUGIN_SERVICE_CALL_IN_PROGRESS', `The service call ${claim.row.id} is already in progress`, {
        originalCallId: claim.row.id,
        retryable: true,
        retryAfterSeconds: 5,
        guidance: 'Retry the same method with the same input and the same idempotency key.',
      });
    }
    if (claim.kind === 'replay') {
      // A stored outcome is replayed to a caller that is still allowed.
      const refusal = await servicePrincipalRefusal(caller.principal, caller.installationId);
      if (refusal) {
        void releaseRuntime(activeRuntime);
        return refusal;
      }
      void releaseRuntime(activeRuntime);
      return claim.result;
    }
    handle = claim.handle;
    const refusal = await serviceCallAuthorizationRefusal(handle, consumer, instance, caller.principal, caller.installationId);
    if (refusal) {
      // The call never ran, so the claim is released and the next caller is
      // not told that the call is in progress.
      await releaseServiceCallClaim(handle);
      void releaseRuntime(activeRuntime);
      return refusal;
    }
  }

  const controller = new AbortController();
  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { timedOut = true; controller.abort(); reject(new Error('SERVICE_TIMEOUT')); }, timeoutMs);
  });
  const invokeProvider = async (callId: string, reconcile: boolean): Promise<unknown> => {
    const invocation = providerInvocation({
      callId,
      reconcile,
      signal: controller.signal,
      caller: {
        installationId: caller.installationId, slug: caller.slug, version: caller.version,
        principal: caller.principal, requestId: caller.requestId,
      },
    });
    return Promise.race([
      // The provider's handler runs in the provider's own database scope: the
      // invocation admits it and the handler scope lets it use its own tables.
      withPluginDatabaseInvocation(request.plugin, instance.id, () => withPluginDatabaseHandler(
        request.plugin, instance.id, () => registration.handler(request.input, invocation),
      )),
      deadline,
    ]);
  };
  try {
    let outcome = await invokeProvider(handle?.callId ?? randomUUID(), handle?.mode === 'reconcile');
    if (isNotExecutedOutcome(outcome)) {
      if (!handle || handle.mode !== 'reconcile') {
        await recordProviderOutcome(false);
        // A provider that reports a non-execution during a normal execution
        // breaks the protocol, and the outcome of the call stays unknown.
        if (handle) await markServiceCallUnknown(handle, { code: 'PLUGIN_SERVICE_PROVIDER_CRASHED', message: 'The provider returned an invalid outcome' });
        return serviceCoreError('PLUGIN_SERVICE_PROVIDER_CRASHED', 'The provider returned an invalid outcome');
      }
      // The provider proved that it committed no effect, so the row returns to
      // RUNNING once and the normal invocation runs with the same call ID.
      const fenced = await fenceNotExecuted(handle, timeoutMs);
      if (!fenced) {
        await recordProviderOutcome(true);
        return lostClaimOutcome(handle.callId, request);
      }
      handle = fenced;
      outcome = await invokeProvider(handle.callId, false);
      if (isNotExecutedOutcome(outcome)) {
        await recordProviderOutcome(false);
        await markServiceCallUnknown(handle, { code: 'PLUGIN_SERVICE_PROVIDER_CRASHED', message: 'The provider returned an invalid outcome' });
        return serviceCoreError('PLUGIN_SERVICE_PROVIDER_CRASHED', 'The provider returned an invalid outcome');
      }
    }
    const result = providerOutcomeToResult(outcome, registration.schemas);
    await recordProviderOutcome(result.ok === true || result.source === 'provider');
    if (handle) {
      // A success and a durable business rejection are terminal outcomes. A
      // Core refusal of the provider's answer is not, and leaves the row
      // unknown, because the effect may still have committed.
      if (result.ok === true) {
        if (!await settleServiceCall(handle, result)) return lostClaimOutcome(handle.callId, request);
      } else if (result.source === 'provider') {
        if (!await settleServiceCall(handle, result)) return lostClaimOutcome(handle.callId, request);
      } else {
        await markServiceCallUnknown(handle, { code: result.error.code, message: result.error.message });
      }
    }
    return result;
  } catch (error) {
    if (timedOut) {
      await recordProviderOutcome(false);
      if (handle) await markServiceCallUnknown(handle, { code: 'PLUGIN_SERVICE_TIMEOUT', message: `The provider ${request.plugin} did not answer within ${timeoutMs}ms` });
      if (handle?.mode === 'reconcile') {
        return lostClaimOutcome(handle.callId, request);
      }
      return serviceCoreError('PLUGIN_SERVICE_TIMEOUT', `The provider ${request.plugin} did not answer within ${timeoutMs}ms`, handle ? unknownOutcomeDetails(handle.callId, request) : undefined);
    }
    if (isPluginBusinessError(error)) {
      // The provider refused the request on purpose. The refusal is the
      // provider's answer, not a failure of the plugin: it keeps its code, it
      // is not recorded as a plugin failure, and it is settled as a durable
      // rejection. A rejection that does not match the declared schema is a
      // failure of the provider and falls through to the crash path.
      const rejection = providerRejection(providerOutcomeToResult({ ok: false, error: { code: error.code, message: error.message, details: error.details ?? null } }, registration.schemas));
      if (rejection) {
        // The provider answered, so the breaker sees a call that worked: a
        // refusal never opens it and closes a probe that was open.
        await recordProviderOutcome(true);
        if (handle) {
          if (!await settleServiceCall(handle, rejection)) return lostClaimOutcome(handle.callId, request);
        }
        return rejection;
      }
    }
    await recordPluginFailure(request.plugin, error, 'service', instance.id);
    await recordProviderOutcome(false);
    if (handle) await markServiceCallUnknown(handle, { code: 'PLUGIN_SERVICE_PROVIDER_CRASHED', message: 'The provider failed to answer the service call' });
    if (handle?.mode === 'reconcile') {
      return lostClaimOutcome(handle.callId, request);
    }
    return serviceCoreError('PLUGIN_SERVICE_PROVIDER_CRASHED', 'The provider failed to answer the service call', handle ? unknownOutcomeDetails(handle.callId, request) : undefined);
  } finally {
    if (timer) clearTimeout(timer);
    void releaseRuntime(activeRuntime);
  }
}

/**
 * The refusals a claimed call still has to pass. An unknown outcome is only
 * reconciled while the participating plugins are the ones the call started
 * with, and only by the principal that started it: the reconciliation may run
 * the effect, and that effect belongs to one principal.
 */
async function serviceCallAuthorizationRefusal(
  handle: ServiceCallHandle,
  consumer: { protectionGeneration: bigint },
  provider: { protectionGeneration: bigint },
  principal: BoundPrincipal | null,
  installationId: string,
): Promise<ServiceResult<never> | null> {
  if (handle.mode === 'reconcile') {
    if (consumer.protectionGeneration !== handle.row.callerGeneration
      || provider.protectionGeneration !== handle.row.providerGeneration) {
      return serviceCoreError('PLUGIN_SERVICE_OUTCOME_UNKNOWN', `The outcome of the service call ${handle.callId} is unknown and cannot be reconciled after a change of the participating plugins`, {
        originalCallId: handle.callId,
        outcomeUnknown: true,
      });
    }
    const mismatch = servicePrincipalMismatch(handle.row, principal);
    if (mismatch) return mismatch;
  }
  return servicePrincipalRefusal(principal, installationId);
}

/**
 * The refusal of a principal that does not own the stored operation. A repair
 * task carries no principal, and it may reconcile an operation that a customer
 * started; the comparison therefore holds only when both principals are known.
 */
function servicePrincipalMismatch(row: ServiceCallRow, principal: BoundPrincipal | null): ServiceResult<never> | null {
  if (!row.principalType || !principal) return null;
  if (row.principalType === principal.type && row.principalId === principal.id) return null;
  return serviceCoreError('PLUGIN_SERVICE_PERMISSION_DENIED', 'The stored operation of this service call belongs to another principal');
}

/** The refusal of a principal that is no longer allowed to act. */
async function servicePrincipalRefusal(principal: BoundPrincipal | null, installationId: string): Promise<ServiceResult<never> | null> {
  if (principal && !await servicePrincipalAllowed(principal, installationId)) {
    return serviceCoreError('PLUGIN_SERVICE_PERMISSION_DENIED', 'The principal of this service call is no longer allowed');
  }
  return null;
}

/**
 * Whether the principal of a service call is still an allowed principal.
 *
 * The durable-task engine owns the principal registry of an installation and
 * already validates the principals of its own tasks, so the check lives there
 * and the runtime does not read the account table itself.
 */
async function servicePrincipalAllowed(principal: BoundPrincipal, installationId: string): Promise<boolean> {
  return taskPrincipalAllowed(installationId, { type: principal.type, id: principal.id });
}

/** The repair instruction of an unknown outcome. */
function unknownOutcomeDetails(callId: string, request: PluginServiceCall) {
  return {
    originalCallId: callId,
    outcomeUnknown: true,
    reconcile: {
      plugin: request.plugin,
      service: request.service,
      version: request.version,
      method: request.method,
      idempotencyKey: request.idempotencyKey,
      instruction: 'Call the same method with the same input and the same idempotency key to reconcile the outcome.',
    },
  };
}

/** The refusal of a lost claim: another caller owns the ledger row now. */
function lostClaimOutcome(callId: string, request: PluginServiceCall): ServiceResult<never> {
  return serviceCoreError('PLUGIN_SERVICE_OUTCOME_UNKNOWN', `The outcome of the service call ${callId} is unknown`, unknownOutcomeDetails(callId, request));
}

/** Whether a provider proved that it committed no effect. */
function isNotExecutedOutcome(outcome: unknown): boolean {
  return outcome !== null && typeof outcome === 'object' && !Array.isArray(outcome)
    && (outcome as { outcome?: unknown }).outcome === 'NOT_EXECUTED';
}

/** The granted permissions of an installation, as a plain array. */
function parseJsonArray(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string');
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

export async function deliverInstallationEvent(installationId: string, event: PluginEvent, signal?: AbortSignal): Promise<string | null> {
  try {
    await ensurePluginRegistryFresh();
  } catch (error) {
    const installation = await prisma.pluginInstallation.findUnique({ where: { id: installationId }, select: { pluginSlug: true } });
    if (installation) await recordPluginFailure(installation.pluginSlug, error, 'event', installationId);
    throw error;
  }
  const instance = await prisma.pluginInstallation.findUnique({ where: { id: installationId }, include: { plugin: true } });
  if (!instance || instance.deletedAt || instance.plugin.deletedAt) return 'deleted';
  if (!instance.enabled) return 'disabled';
  // An event that occurs while the installation is not operational is not
  // delivered and not queued for later: the reconciliation read finds the
  // order instead.
  if (instance.taskDependencyUnavailable) return 'dependency-unavailable';
  const signingError = pluginSigningError(instance.plugin);
  if (signingError) throw signingError;
  const subscription = await prisma.pluginEventSubscription.findUnique({
    where: { pluginSlug_eventType_version: { pluginSlug: instance.pluginSlug, eventType: event.type, version: event.version } },
  });
  if (!subscription) return 'subscription_removed';
  const manifest = await readPluginManifest(instance.plugin);
  let runtime: InternalRuntime;
  try {
    runtime = await ensureInternalRuntime(instance.pluginSlug, manifest, {
      slug: instance.pluginSlug, zipHash: instance.plugin.zipHash || '', installationId, protectionGeneration: instance.protectionGeneration, instanceKey: instance.instanceKey, config: decryptPluginConfig(manifest, parseJsonObject(instance.configJson)),
    }, true);
  } catch (error) {
    await recordPluginFailure(instance.pluginSlug, error, 'event', installationId);
    throw error;
  }
  try {
    const handler = runtime.handlers.get(`${event.type}:${event.version}`);
    if (!handler) throw new Error(`Event handler missing for ${installationId}/${event.type}:${event.version}`);
    const latest = await prisma.pluginInstallation.findUnique({ where: { id: installationId }, include: { plugin: true } });
    if (!latest || latest.deletedAt || latest.plugin.deletedAt) return 'deleted';
    if (!latest.enabled) return 'disabled';
    if (!await prisma.pluginEventSubscription.findUnique({
      where: { pluginSlug_eventType_version: { pluginSlug: latest.pluginSlug, eventType: event.type, version: event.version } },
    })) return 'subscription_removed';
    await withPluginMigrationGate(instance.pluginSlug, () => withPluginDatabaseInvocation(instance.pluginSlug, installationId, async () => {
      try { await handler(event); }
      catch (error) { if (isPluginDatabaseError(error)) throw error; throw new Error(redactPluginText(error instanceof Error ? error.message : String(error), runtime.config, manifest)); }
    }, signal));
    return null;
  } finally {
    await releaseRuntime(runtime);
  }
}

export type RepairRuntimeIdentity = Readonly<{ installationId: string; generation: bigint; zipHash: string; name: string; version: number; declaration: string }>;

/** Readiness runs without a task scope and never authorizes plugin writes. */
export async function prepareRepairBootstrap(slug: string, installationId: string): Promise<RepairRuntimeIdentity> {
  const instance = await prisma.pluginInstallation.findUnique({ where: { id: installationId }, include: { plugin: true } });
  if (!instance || instance.pluginSlug !== slug || instance.deletedAt || instance.plugin.deletedAt || !instance.enabled) throw new ApiError('PLUGIN_DISABLED');
  if (instance.taskDependencyUnavailable) throw new ApiError('PLUGIN_SERVICE_DEPENDENCY_UNAVAILABLE');
  const manifest = await readPluginManifest(instance.plugin);
  const selected = manifest.repairBootstrap;
  const declaration = manifest.tasks?.find(task => task.name === selected?.name && task.version === selected?.version);
  if (!selected || !declaration) throw new ApiError('PLUGIN_TASK_BOOTSTRAP_NOT_ALLOWED');
  const pending = ensureInternalRuntime(slug, manifest, { slug, installationId, zipHash: instance.plugin.zipHash || '', protectionGeneration: instance.protectionGeneration, instanceKey: instance.instanceKey, config: decryptPluginConfig(manifest, parseJsonObject(instance.configJson)) }, true);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  try {
    const runtime = await Promise.race([pending, new Promise<never>((_, reject) => { timer = setTimeout(() => { expired = true; reject(new ApiError('PLUGIN_TIMEOUT')); }, 10_000); })]);
    try {
      if (!runtime.taskHandlers.has(`${selected.name}:${selected.version}`)) throw new ApiError('PLUGIN_TASK_BOOTSTRAP_NOT_ALLOWED');
      return Object.freeze({ installationId, generation: instance.protectionGeneration, zipHash: instance.plugin.zipHash || '', name: selected.name, version: selected.version, declaration: taskDeclarationIdentity(declaration) });
    } finally { await releaseRuntime(runtime); }
  } finally {
    if (timer) clearTimeout(timer);
    if (expired) void pending.then(releaseRuntime).catch(() => undefined);
  }
}

export async function invokePluginTask(claim: TaskClaim, input: TaskInput): Promise<unknown> {
  await prisma.$transaction(tx => assertTaskClaim(tx, claim));
  const instance = await prisma.pluginInstallation.findUniqueOrThrow({ where: { id: claim.task.installationId }, include: { plugin: true } });
  const manifest = await readPluginManifest(instance.plugin);
  const config = decryptPluginConfig(manifest, parseJsonObject(instance.configJson));
  const permit = await sharedProtection.breaker(pluginProtectionScope(instance.id, claim.generation));
  if (!permit) throw new ApiError('PLUGIN_CIRCUIT_OPEN');
  const runtime = await ensureInternalRuntime(instance.pluginSlug, manifest, { slug: instance.pluginSlug, zipHash: claim.zipHash, installationId: instance.id, protectionGeneration: claim.generation, instanceKey: instance.instanceKey, config }, true);
  try {
    await prisma.$transaction(tx => assertTaskClaim(tx, claim));
    const registration = runtime.taskHandlers.get(`${claim.task.name}:${claim.task.version}`);
    if (!registration) throw new ApiError('PLUGIN_TASK_DECLARATION_INVALID');
    const result = await withPluginDatabaseInvocation(instance.pluginSlug, instance.id, () => withPluginDatabaseHandler(instance.pluginSlug, instance.id, async () => {
      if (claim.hook) {
        if (!registration.options.onFinalFailure) throw new ApiError('PLUGIN_TASK_DECLARATION_INVALID');
        return registration.options.onFinalFailure.handler({ taskId:input.taskId,payload:input.payload,idempotencyKey:input.idempotencyKey,attempt:input.attempt,claimId:input.claimId,fence:input.fence,principal:input.principal,signal:input.signal,lastError: claim.task.lastError as { code: string; message: string } ?? { code: 'PLUGIN_ERROR', message: 'Plugin task failed.' } });
      }
      return registration.handler(input);
    }), input.signal);
    await sharedProtection.result(permit, true);
    return result;
  } catch (error) {
    if (!isDatabaseUnavailable(error) && !(error instanceof ApiError && ['PLUGIN_TASK_CLAIM_LOST','PLUGIN_TASK_PRINCIPAL_NOT_ALLOWED','PLUGIN_DISABLED','PLUGIN_SERVICE_DEPENDENCY_UNAVAILABLE'].includes(error.code))) await sharedProtection.result(permit, false);
    throw error;
  } finally { await releaseRuntime(runtime); }
}

export async function validateCandidateRuntime(slug: string, zipHash: string, manifest: PluginManifest, installationId: string, config: Record<string, unknown>): Promise<void> {
  try {
  const pkg = await pluginPackageStore.get(slug, zipHash);
  if (!pkg) throw new Error(`Plugin package missing: ${slug}`);
  const mod = await loadPluginEntryModule(pkg.getEntryPath(manifest.entryModule || 'server/index.js'));
  const entry = mod.default || mod;
  if (!isContractV1Runtime(entry)) throw new Error('Plugin entry module must export an object with register(ctx)');
  const app = Fastify({ logger: false });
  try {
    const instance = await prisma.pluginInstallation.findUniqueOrThrow({ where:{id:installationId} });
    // A provider registers its methods during the validation as well: the
    // candidate has to prove that it provides exactly what its manifest
    // declares, with a readable schema for every method.
    const serviceSchemas = await readServiceSchemas(pkg, manifest);
    await registerContractV1Runtime(app, entry, { slug, installationId, generation:instance.protectionGeneration, zipHash, version: manifest.version, config, configSchema: manifest.configSchema, declaredContracts: manifest.contracts || [], subscriptions: manifest.subscriptions || [], tasks: manifest.tasks || [], declaredServices: manifest.services || [], serviceSchemas });
    await app.ready();
  } finally { await app.close(); }
  } catch (error) {
    if (error instanceof ApiError && ['PLUGIN_MIGRATION_LEGACY_FORMAT','PLUGIN_TASK_DECLARATION_INVALID','PLUGIN_TASK_LIMIT_CONFLICT'].includes(error.code)) throw error;
    await recordPluginFailure(slug, error, 'candidate', installationId, { config, manifest });
    throw new Error(await redactPluginFailure(slug, error, installationId, { config, manifest }));
  }
}

async function forwardToInternalFastify(
  slug: string,
  manifest: PluginManifest,
  request: FastifyRequest,
  reply: FastifyReply,
  forwardPath: string,
  ctx: GatewayContext,
  requestId: string,
  caller: CallerType
): Promise<void> {
  const installation = await prisma.pluginInstallation.findUnique({ where: { id: ctx.installationId } });
  if (!installation?.enabled || installation.deletedAt || installation.protectionGeneration !== ctx.protectionGeneration) throw new ApiError('PLUGIN_DISABLED');
  // The gateway of a plugin that is not operational is closed: the graph
  // publishes that state on the installation.
  if (installation.taskDependencyUnavailable) throw new ApiError('PLUGIN_SERVICE_DEPENDENCY_UNAVAILABLE');
  const scope = pluginProtectionScope(installation.id, installation.protectionGeneration);
  const limit = await sharedProtection.rate(`${scope}:http`, 60000, 60);
  if (!limit.allowed) {
    reply.code(429).header('Retry-After', limit.retryAfter).header('Cache-Control', 'no-store')
      .send({ success: false, error: { code: 'PLUGIN_GATEWAY_RATE_LIMITED', message: 'Plugin request limit exceeded' } });
    return;
  }
  const permit = await sharedProtection.breaker(scope);
  if (!permit) {
    reply.code(503).header('Retry-After', 30).header('Cache-Control', 'no-store')
      .send({ success: false, error: { code: 'PLUGIN_CIRCUIT_OPEN', message: 'Plugin is temporarily unavailable' } });
    return;
  }
  const bound = await prisma.pluginInstallation.findUnique({ where: { id: installation.id } });
  if (!bound?.enabled || bound.deletedAt || bound.protectionGeneration !== installation.protectionGeneration) throw new ApiError('PLUGIN_DISABLED');
  let runtime: InternalRuntime | undefined;
  let injected = false;
  try {
    // The runtime setup has its own budget: a slow load must not take the
    // budget of the request away from a healthy plugin.
    let setupTimeout: NodeJS.Timeout | undefined;
    const setupDeadline = new Promise<never>((_, reject) => {
      setupTimeout = setTimeout(() => reject(new PluginGatewayError(
        `Plugin "${slug}" setup timeout (${PLUGIN_SETUP_TIMEOUT_MS}ms)`,
        'PLUGIN_TIMEOUT',
        504
      )), PLUGIN_SETUP_TIMEOUT_MS);
    });
    try {
      runtime = await setupRuntimeWithinDeadline(ensureInternalRuntime(slug, manifest, ctx, true), setupDeadline);
    } catch (error) {
      // The setup failed: the plugin is at fault, so the failure is recorded and counted.
      await recordPluginFailure(slug, error, 'gateway', installation.id, { config: ctx.config, manifest });
      await sharedProtection.result(permit, false);
      throw error;
    } finally {
      if (setupTimeout) clearTimeout(setupTimeout);
    }
    const activeRuntime = runtime;
    const databaseAbort = new AbortController();
    let timeout: NodeJS.Timeout | undefined;
    // The budget of the request starts once the setup succeeded.
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        databaseAbort.abort();
        reject(new PluginGatewayError(
          `Plugin "${slug}" request timeout (${REQUEST_TIMEOUT_MS}ms)`,
          'PLUGIN_TIMEOUT',
          504
        ));
      }, pluginDatabaseLimit('invocationMs', REQUEST_TIMEOUT_MS));
    });
    try {

  const query = getQueryStringFromRawUrl(request.raw.url);
  const forwardUrl = toForwardUrl(forwardPath, query);

  // Sanitize and inject headers
  let headers = sanitizeForwardHeaders(request.headers as any);
  headers = injectPlatformHeaders(headers, ctx, requestId, request, caller);

  let payload: any = undefined;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    const body: any = (request as any).body;
    if (body === undefined || body === null) {
      payload = undefined;
    } else if (Buffer.isBuffer(body) || typeof body === 'string') {
      payload = body;
    } else {
      payload = JSON.stringify(body);
      if (!headers['content-type']) {
        headers['content-type'] = 'application/json';
      }
    }
  }

  // Timeout wrapper for internal inject
  const latest = await prisma.pluginInstallation.findUnique({ where: { id: installation.id } });
  if (!latest?.enabled || latest.deletedAt || latest.protectionGeneration !== installation.protectionGeneration) {
    throw new ApiError('PLUGIN_DISABLED');
  }
  const identity = (request as any).apiToken ? null : (request as any).user;
  const principal = await recordTaskPrincipal(installation.id, identity ? { id: identity.id || identity.userId, role: identity.role } : null);
  const invocation = withTaskScope({ installationId: installation.id, generation:installation.protectionGeneration, zipHash:ctx.zipHash, request: true, principal, actorId: principal?.id ?? 'anonymous', signal: databaseAbort.signal }, () => withPluginMigrationGate(slug, () => withPluginDatabaseInvocation(slug, installation.id, async () => activeRuntime.app.inject({
      method: request.method as any,
      url: forwardUrl,
      headers,
      payload,
    }), databaseAbort.signal)));
  injected = true;
  const invocationKey = Symbol();
  contractInvocations.set(invocationKey, { kind: 'gateway-request', id: requestId, installationId: installation.id, promise: invocation });
  void invocation.finally(() => contractInvocations.delete(invocationKey)).catch(() => undefined);
  void invocation.finally(() => releaseRuntime(activeRuntime)).catch((error) => console.error('Failed to close retired plugin runtime', redactPluginText(String(error), ctx.config, manifest)));
  const res = await Promise.race([
    invocation,
    deadline,
  ]);

  const raw = (res as any).rawPayload;
  const body = raw !== undefined ? raw : res.payload;
  let replaceError = res.statusCode >= 500;
  if (res.statusCode >= 400 && !replaceError) {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    if (bytes.length > MAX_RESPONSE_SIZE_BYTES) replaceError = true;
    else { try { JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { replaceError = true; } }
  }
  await sharedProtection.result(permit, !replaceError);
  if (replaceError) { sendMappedError(reply, new ApiError('PLUGIN_ERROR')); return; }
  reply.code(res.statusCode);
  for (const [k, v] of Object.entries(res.headers)) {
    const name = k.toLowerCase();
    // The caller-visible IDs belong to Core, not to the injected plugin.
    if (name === 'x-request-id' || name === 'x-trace-id' ||
        ['connection', 'keep-alive', 'transfer-encoding'].includes(name)) continue;
    if (v !== undefined) reply.header(k, v as any);
  }

  reply.send(body);
    } catch (error) {
      if (!(error instanceof SharedProtectionUnavailable) && !isDatabaseUnavailable(error) && !(error instanceof ApiError && ['PLUGIN_DISABLED', 'PLUGIN_MAINTENANCE', 'DATABASE_UNAVAILABLE', 'PLUGIN_DATABASE_BUSY', 'PLUGIN_DATABASE_OUTCOME_UNKNOWN'].includes(error.code)) && injected) await sharedProtection.result(permit, false);
      throw error;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  } finally {
    if (runtime && !injected) await releaseRuntime(runtime);
  }
}

/**
 * Warm up plugin runtime for all enabled instances
 * With hot upgrade support, restartRequired is ALWAYS false (no restart needed)
 */
export async function warmPluginRuntime(slug: string): Promise<{ restartRequired: boolean }> {
  const plugin = await getPluginPackage(slug);
  if (!plugin) throw new PluginGatewayError(`Plugin "${slug}" not found`, 'PLUGIN_NOT_FOUND', 404);
  const signingError = pluginSigningError(plugin);
  if (signingError) throw new PluginGatewayError(signingError.message, signingError.code as PluginGatewayErrorCode, 503);
  const manifest = await readPluginManifest(plugin);
  if (manifest.runtimeType !== 'internal-fastify') {
    return { restartRequired: false };
  }

  // Get all enabled instances for this plugin
  const instances = await getPluginInstances(slug);
  const enabledInstances = instances.filter(inst => inst.enabled && !inst.deletedAt);

  for (const instance of enabledInstances) {
    // Create context for this instance
    const ctx: GatewayContext = {
      slug,
      zipHash: plugin.zipHash || '',
      installationId: instance.id,
      protectionGeneration: instance.protectionGeneration,
      instanceKey: instance.instanceKey,
      config: decryptPluginConfig(manifest, parseJsonObject(instance.configJson)),
    };

    try {
      // ensureInternalRuntime will handle hot upgrade automatically (version change triggers new import)
      await ensureInternalRuntime(slug, manifest, ctx);
    } catch (error) {
      // Log but continue with other instances
      console.error(`Failed to warm runtime for instance ${instance.instanceKey}:`, redactPluginText(String(error), ctx.config, manifest));
    }
  }

  // Hot upgrade enabled: NEVER requires restart
  return { restartRequired: false };
}

/**
 * Warm up a specific plugin instance runtime
 * With hot upgrade support, restartRequired is ALWAYS false (no restart needed)
 */
export async function warmPluginInstanceRuntime(
  slug: string,
  installationId: string,
  config?: Record<string, unknown>,
): Promise<{ restartRequired: boolean }> {
  const plugin = await getPluginPackage(slug);
  if (!plugin) throw new PluginGatewayError(`Plugin "${slug}" not found`, 'PLUGIN_NOT_FOUND', 404);
  const instance = await getInstanceById(installationId);
  if (!instance || instance.pluginSlug !== slug) {
    throw new PluginGatewayError(
      `Instance "${installationId}" not found for plugin "${slug}"`,
      'INSTANCE_NOT_FOUND',
      404
    );
  }
  if (!instance.enabled || instance.deletedAt) {
    throw new PluginGatewayError(`Instance "${installationId}" is disabled`, 'PLUGIN_DISABLED', 503);
  }
  const manifest = await readPluginManifest(plugin);
  if (manifest.runtimeType !== 'internal-fastify') {
    return { restartRequired: false };
  }

  const ctx: GatewayContext = {
    slug,
    zipHash: plugin.zipHash || '',
    installationId: instance.id,
    protectionGeneration: instance.protectionGeneration,
    instanceKey: instance.instanceKey,
    config: config ?? decryptPluginConfig(manifest, parseJsonObject(instance.configJson)),
  };

  // ensureInternalRuntime will handle hot upgrade automatically (version change triggers new import)
  await ensureInternalRuntime(slug, manifest, ctx);

  // Hot upgrade enabled: NEVER requires restart
  return { restartRequired: false };
}

const registryRefresh = createRegistryRefresh(warmPluginInstanceRuntime);
export const ensurePluginRegistryFresh = registryRefresh.ensurePluginRegistryFresh;
export const resetPluginRegistryFreshness = registryRefresh.resetPluginRegistryFreshness;
export const reconcilePluginState = registryRefresh.reconcilePluginState;
export const loadEnabledPluginRuntimes = registryRefresh.loadEnabledPluginRuntimes;

export async function handlePluginGateway(
  request: FastifyRequest<{ Params: { slug: string } | { slug: string; '*': string } }>,
  reply: FastifyReply,
  forwardPath: string,
  fastify?: FastifyInstance,
  options?: GatewayResolutionOptions
): Promise<void> {
  const slug = (request.params as any).slug as string;
  const requestId = generateRequestId();
  const trace = request.traceContext;
  const startTime = trace ? 0 : Date.now();

  let ctx: GatewayContext | null = null;
  let statusCode = 500;
  const caller = request[pluginPageAdmission]?.surface ?? inferCaller(request);
  // The gateway ID is issued by Core, even when the inbound correlation ID
  // came from a caller. Join the two in the request record without forwarding
  // caller-controlled correlation as the trusted plugin ID.
  const gatewayTrace: { requestId: string; caller: CallerType; installationId?: string } = { requestId, caller };
  if (trace) trace.pluginGateway = gatewayTrace;

  try {
    await assertPluginNotPaused(slug);
    await ensurePluginRegistryFresh(slug);
    // Resolve instance context (handles instance selection, validation, and enable check)
    ctx = await resolveGatewayContext(slug, request, options);
    gatewayTrace.installationId = ctx.installationId;

    // Read manifest
    const plugin = await getPluginPackage(slug);
    if (!plugin) throw new PluginGatewayError(`Plugin "${slug}" not found`, 'PLUGIN_NOT_FOUND', 404);
    if (ctx.zipHash !== (plugin.zipHash || '')) ctx = await resolveGatewayContext(slug, request, options);
    gatewayTrace.installationId = ctx.installationId;
    const manifest = await readPluginManifest(plugin);

    await forwardToInternalFastify(slug, manifest, request, reply, forwardPath, ctx, requestId, caller);
    statusCode = reply.statusCode;
    return;
  } catch (error) {
    if (error instanceof SharedProtectionUnavailable) { statusCode = 503; sendProtectionUnavailable(reply); return; }
    if (error instanceof ApiError) statusCode = error.statusCode;
    throw error;
  } finally {
    // Hosted gateway requests are accounted for by their Core completion
    // record. A standalone gateway can still emit its own safe audit entry.
    if (!trace) logAudit({
      timestamp: new Date().toISOString(),
      installationId: ctx?.installationId,
      route: request.routeOptions.url,
      method: request.method,
      statusCode,
      latencyMs: Date.now() - startTime,
      caller,
      requestId,
    }, fastify);
  }
}
