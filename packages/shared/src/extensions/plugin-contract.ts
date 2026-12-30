import { isEventVersion, type EventKey, type EventVersion, type EventPayload, type EventSubscription, type PluginEvent } from '../events/registry';
import { parsePluginConfigSchema } from './plugin-config-schema';

export const PLUGIN_CATEGORIES = [
  'payment',
  'shipping',
  'tax',
  'fulfillment',
  'notification',
  'identity',
  'integration',
] as const;

export const PLUGIN_LIFECYCLE_HOOKS = [
  'onInstall',
  'onEnable',
  'onDisable',
  'onUninstall',
  'onUpgrade',
] as const;

/**
 * The plugin slugs that ship with the Core distribution itself.
 *
 * These slugs are reserved: only the built-in package source may install them.
 * An upload or a marketplace install of one of these slugs is rejected.
 */
export const BUILTIN_PLUGIN_SLUGS = [
  'manual-payment',
  'free-shipping',
  'zero-tax',
  'manual-fulfillment',
  'console-email',
] as const;

export type PluginRuntimeType = 'internal-fastify';

export const INTERNAL_FASTIFY_HOST_PROTOCOL = 'internal-fastify-v1';

export type PluginHostProtocol = typeof INTERNAL_FASTIFY_HOST_PROTOCOL;

/** Plugin gateway business messages are bounded plain text, never HTML. */
export interface PluginBusinessErrorResponse {
  success: false;
  error: { code: string; message: string };
}

/**
 * Trust level assigned to a plugin at install time.
 *
 * - `builtin`      — ships with the Jiffoo distribution itself.
 * - `signed`       — has a verified publisher signature.
 * - `unsigned`     — has no verified publisher signature.
 *
 * Trust describes publisher accountability. Every trust tier uses the same
 * in-process runtime and gateway contract.
 */
export type PluginTrustLevel = 'builtin' | 'signed' | 'unsigned';

export type PluginCategory = (typeof PLUGIN_CATEGORIES)[number];
export type LifecycleHookName = (typeof PLUGIN_LIFECYCLE_HOOKS)[number];

/**
 * The capability contracts the Core publishes, with the version of each.
 *
 * This catalogue is the single source of truth: the manifest validation, the
 * extension registry and the contract runtime all read the version of a
 * contract from here instead of repeating the rule.
 */
export const PLUGIN_CONTRACT_VERSIONS = {
  payment: 2,
  refund: 1,
  shipping: 1,
  tax: 1,
  fulfillment: 1,
  digitalDelivery: 1,
  notification: 3,
  identity: 1,
  attribution: 1,
  promotion: 1,
} as const;

/** The name of a published capability contract. */
export type PluginContractName = keyof typeof PLUGIN_CONTRACT_VERSIONS;

export type PluginContractDeclaration = { name: 'payment'; version: 2 }
  | { name: 'shipping' | 'tax' | 'fulfillment' | 'refund'; version: 1 }
  | { name: 'notification'; version: 3 }
  | { name: 'identity' | 'attribution' | 'promotion' | 'digitalDelivery'; version: 1 };

export type PluginDatabaseJson = null | boolean | number | string | readonly PluginDatabaseJson[] | { readonly [key: string]: PluginDatabaseJson };
export type PluginDatabaseParameter = PluginDatabaseJson | Date | Uint8Array;
export interface PluginDatabaseOptions { readonly signal?: AbortSignal; }
export interface PluginDatabaseResult<Row extends Record<string, unknown>> {
  readonly rows: readonly Row[];
  readonly rowCount: number | null;
}
export interface PluginDatabaseTransaction {
  query<Row extends Record<string, unknown> = Record<string, unknown>>(text: string, values: readonly PluginDatabaseParameter[], options?: PluginDatabaseOptions): Promise<PluginDatabaseResult<Row>>;
}
export interface PluginDatabase extends PluginDatabaseTransaction {
  transaction<T>(run: (transaction: PluginDatabaseTransaction) => Promise<T>, options?: PluginDatabaseOptions): Promise<T>;
}

export type TaskPrincipal = Readonly<{ type: 'customer' | 'admin'; id: string }>;
export interface TaskInput {
  taskId: string;
  payload: PluginDatabaseJson;
  idempotencyKey: string;
  attempt: number;
  claimId: string;
  fence: string;
  isFinalAttempt: boolean;
  signal: AbortSignal;
  heartbeat(progress?: PluginDatabaseJson): Promise<void>;
  principal: TaskPrincipal | null;
}
export interface TaskFinalFailureInput extends Omit<TaskInput, 'isFinalAttempt' | 'heartbeat'> {
  lastError: { code: string; message: string };
}
export interface TaskHandlerOptions {
  concurrency: number;
  maxAttempts: number;
  maxRuntimeSeconds: number;
  onFinalFailure?: { maxRuntimeSeconds: number; handler(input: TaskFinalFailureInput): unknown | Promise<unknown> };
}
export interface TaskStatus {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';
  paused: boolean;
  pauseReason?: 'plugin-disabled' | 'dependency-unavailable';
  attempt: number;
  lastError: { code: string; message: string } | null;
  result?: PluginDatabaseJson;
  finalFailure?: { status: 'pending' | 'running' | 'succeeded' | 'failed' | 'unknown' | 'suppressed'; suppressionReason?: string; lastError?: { code: string; message: string } };
}
export interface PluginTasks {
  handle(name: string, version: number, handler: (input: TaskInput) => unknown | Promise<unknown>, options: TaskHandlerOptions): void;
  enqueue(name: string, version: number, payload: PluginDatabaseJson, options: { idempotencyKey: string; runAt?: string; delayMs?: number; principal?: TaskPrincipal }): Promise<TaskStatus>;
  get(id: string): Promise<TaskStatus>;
  list(options: { status?: TaskStatus['status']; cursor?: string; limit?: number }): Promise<{ items: TaskStatus[]; nextCursor: string | null }>;
  cancel(id: string): Promise<TaskStatus>;
}

/** Permanent failure still requires a live claim and follows normal compensation. */
export class TaskPermanentError extends Error {
  readonly name = 'TaskPermanentError';
  constructor(readonly code: string, message: string) {
    super(message);
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(code) || !message || message.length > 512 || /[<>\u0000-\u001f]/.test(message)) throw new Error('Invalid permanent task error');
  }
}

/**
 * The marker of a deliberate business rejection.
 *
 * The marker is a global symbol, so a plugin that bundles its own copy of the
 * SDK marks the error the way Core recognises it.
 */
export const PLUGIN_BUSINESS_ERROR = Symbol.for('jiffoo.plugin.businessError');

/**
 * A deliberate rejection of a plugin.
 *
 * A plugin raises it when it understands the request and refuses it: the
 * balance is too low, the address is not served, the quota is spent. The
 * rejection is not a failure of the plugin, and it carries a code the caller
 * can act on.
 *
 * A rejection raised inside a plugin transaction rolls that transaction back
 * and reaches the plugin's own service layer unchanged, so the plugin answers
 * with `ctx.services.businessError(...)` instead of a system failure. Every
 * other exception is a failure of the plugin and keeps the sanitised
 * `PLUGIN_ERROR` of Core.
 */
export class PluginBusinessError extends Error {
  readonly [PLUGIN_BUSINESS_ERROR] = true;
  name = 'PluginBusinessError';
  constructor(readonly code: string, message: string, readonly details?: unknown) {
    super(message);
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(code) || !message || message.length > 512 || /[<>\u0000-\u001f]/.test(message)) throw new Error('Invalid business rejection');
  }
}

/**
 * Whether an exception is a deliberate business rejection of a plugin.
 *
 * The marker says that the exception claims to be a refusal; it does not make
 * the refusal valid. A marked exception without a code and a message is
 * checked against the declared schema like every other refusal, and a refusal
 * that does not match it is a failure of the provider.
 */
export function isPluginBusinessError(error: unknown): error is PluginBusinessError {
  return !!error && typeof error === 'object' && (error as Record<symbol, unknown>)[PLUGIN_BUSINESS_ERROR] === true;
}

export interface PluginFileReference {
  readonly reference: string;
  readonly contentType: 'image/png' | 'image/jpeg' | 'image/webp' | 'application/pdf' | 'text/plain';
  readonly size: number;
  readonly sha256: string;
}
export interface PluginStorageOptions {
  /** Only an unbound, live repair task may select a validated installation principal. */
  readonly owner?: TaskPrincipal;
  readonly signal?: AbortSignal;
}
export interface PluginStorage {
  put(input: PluginStorageOptions & { content: Uint8Array | AsyncIterable<Uint8Array>; contentType: PluginFileReference['contentType'] }): Promise<PluginFileReference>;
  get(reference: string, options?: PluginStorageOptions): Promise<Uint8Array>;
  readUrl(reference: string, options?: PluginStorageOptions): Promise<{ url: string; expiresAt: string }>;
  publish(reference: string): Promise<{ publicationId: string }>;
  unpublish(reference: string): Promise<{ revoked: true }>;
  publicUrl(publicationId: string): Promise<{ url: string; expiresAt: string }>;
  retain(reference: string, key: string): Promise<{ retained: boolean }>;
  release(reference: string, key: string): Promise<{ retained: boolean }>;
  delete(reference: string, input: { idempotencyKey: string }): Promise<{ operationId: string; status: string }>;
  deletion(operationId: string): Promise<{ operationId: string; status: string; lastError: string | null; completedAt: string | null; erasureScope: 'active-object' }>;
}

export interface PluginContext {
  plugin: { slug: string; installationId: string; version: string };
  config: Readonly<Record<string, unknown>>;
  /**
   * Parameterized queries and transactions admitted only during a live handler.
   *
   * Plugin code is trusted in-process code. The plugin database applies a
   * `search_path` default that points at the plugin's own schema, so an
   * unqualified table name does not reach a Core table by accident. That is a
   * naming convention, not a table-level boundary: a schema-qualified statement
   * (`public.orders`) can still reach Core tables, and Core applies no
   * table-level permission boundary to the plugin database role;
   * it does not isolate a malicious plugin.
   *
   * Registration, detached timers and captured transactions after settlement
   * cannot use this API.
   */
  readonly database: PluginDatabase;
  readonly tasks: PluginTasks;
  readonly storage: PluginStorage;
  logger: { info(message: string, data?: unknown): void; warn(message: string, data?: unknown): void; error(message: string, data?: unknown): void };
  http: { route(route: { method: string; path: string; handler: (...args: any[]) => unknown }): void };
  events: { subscribe<K extends EventKey, V extends EventVersion>(eventType: K, version: V, handler: (event: PluginEvent<K, V>) => Promise<unknown> | unknown): void };
  contracts: { implement(name: string, version: number, implementation: Record<string, (input: unknown) => Promise<unknown> | unknown>): void };
  /** The core-mediated service contract of G4. */
  readonly services: PluginServices;
  /** The permissioned commerce read of G4-R. */
  readonly commerce: PluginCommerce;
  readonly customers: PluginCustomers;
  readonly authorization: { require(action: string): Promise<void> };
}

/** The principal a service call carries. Core builds it; a caller never does. */
export type BoundPrincipal = { type: 'customer' | 'admin'; id: string };

/** The outcome a provider returns. A business rejection is a result, not a throw. */
export type ProviderOutcome<T> =
  | { ok: true; data: T }
  | { ok: false; source: 'provider'; error: { code: string; message: string; details: unknown } };

/** The result of a service call. The source discriminator is mandatory. */
export type ServiceResult<T> =
  | { ok: true; data: T }
  | { ok: false; source: 'provider'; error: { code: string; message: string; details: unknown } }
  | { ok: false; source: 'core'; error: { code: string; message: string; details?: unknown } };

/** What Core hands a provider with every invocation. */
export type ProviderInvocation = {
  callId: string;
  reconcile: boolean;
  signal: AbortSignal;
  caller: Readonly<{
    installationId: string; slug: string; version: string;
    principal: BoundPrincipal | null; requestId: string;
  }>;
};

/** A provider's handler for one method. */
export type ProviderHandler<I = unknown, O = unknown> = (
  input: I,
  context: ProviderInvocation,
) => Promise<ProviderOutcome<O> | { outcome: 'NOT_EXECUTED' }>;

/** The request of a service call. */
export interface PluginServiceCall {
  plugin: string;
  service: string;
  version: number;
  method: string;
  input: unknown;
  idempotencyKey: string;
  timeoutMs?: number;
}

/** The service surface of a plugin. */
export interface PluginServices {
  /** Registers the provider's methods. The registration must match the manifest exactly. */
  provide(service: string, version: number, methods: Record<string, ProviderHandler>): void;
  /** Calls a provider's method through Core. */
  call(request: PluginServiceCall): Promise<ServiceResult<unknown>>;
  /** Builds a business rejection that passes through the provider arm unchanged. */
  businessError(error: { code: string; message: string; details?: unknown }): {
    ok: false; source: 'provider'; error: { code: string; message: string; details: unknown };
  };
}

/** The paid order a commerce read returns. */
export interface PaidOrder {
  orderId: string;
  orderNumber: string;
  customerId: string;
  paidAt: string;
  currency: string;
  paymentStatus: string;
  amounts: { subtotal: string; shipping: string; tax: string; total: string };
  items: EventPayload<'order.paid'>['order']['items'];
}

/** The commerce read a plugin may ask for, with the permission `commerce:orders.read`. */
export interface PurchasableVariant {
  categoryId?: string | null;
  spuCode?: string;
  skuCode?: string;
  variantId: string;
  productId: string;
  slug: string;
  title: string;
  variantTitle: string;
  currency: string;
  price: string;
  availability: 'available' | 'out_of_stock';
}
export interface PluginCustomer {
  id: string;
  displayName: string;
  email: string;
  /** Locale-relative destination in the Core administrator shell. */
  accountPath: string;
}
export interface PluginCustomers {
  lookup(request: { ids: string[] }): Promise<{ items: PluginCustomer[]; nextCursor: string | null }>;
  search(request: { query: string; afterId?: string; limit?: number }): Promise<{ items: PluginCustomer[]; nextCursor: string | null }>;
}
export interface PluginCommerce {
  fulfillment?: {
    start(input: { orderId: string; unitId: string; idempotencyKey: string }): Promise<{ id: string; requestKey: string; status: string }>;
    observe(input: { orderId: string; executionId: string; observation: import('../advanced-orders').FulfillmentObservationEvidence }): Promise<{ id: string; disposition: string }>;
  };
  purchase?: {
    propose(request: { offerRef: string; externalReference: string }): Promise<{
      id: string; expiresAt: string; items: Array<{ productId: string; variantId: string; quantity: number }>;
    }>;
  };
  promotions?: {
    publish(request: import('./contracts/promotion-v1').PromotionPublication): Promise<{ id: string; version: string }>;
  };
  products: {
    getVariants(request: { variantIds: string[]; locale: string }): Promise<{ items: PurchasableVariant[] }>;
  };
  orders: {
    listPaid(request: { from: string; to: string; cursor?: string | null; limit?: number }): Promise<{
      items: PaidOrder[];
      nextCursor: string | null;
      from: string;
      to: string;
    }>;
  };
}

export interface PluginEntryModule {
  register(ctx: PluginContext): void | Promise<void>;
}

export interface PluginMigrationDeclaration {
  id: string;
  order: number;
  path: string;
  sha256: string;
}

export interface PluginDatabaseDeclaration {
  apiVersion: 1;
  migrations: PluginMigrationDeclaration[];
}

export interface PluginPageDeclaration {
  id: string;
  path: string;
  entry: string;
  title: { en: string; 'zh-Hans': string; 'zh-Hant': string };
}
export interface PluginStorefrontPageDeclaration extends PluginPageDeclaration {
  placements: Array<'header-nav' | 'account-menu' | 'footer'>;
  requiresLogin: boolean;
}
export interface PluginUiDeclaration {
  bridgeVersion: 1;
  assetDirectory: string;
  storefrontPages: PluginStorefrontPageDeclaration[];
  adminPages: PluginPageDeclaration[];
}
export interface PluginTaskDeclaration {
  name: string;
  version: number;
  concurrency: number;
  maxAttempts: number;
  maxRuntimeSeconds: number;
  onFinalFailure?: { maxRuntimeSeconds: number };
}
/** Explicitly authorizes one declared task as the administrator's unbound repair entry. */
export interface PluginRepairBootstrapDeclaration {
  name: string;
  version: number;
}
export interface PluginServiceDeclaration {
  name: string;
  version: number;
  methods: Array<{ name: string; idempotencyRequired: boolean; schema: string }>;
}
export interface PluginServiceDependencyDeclaration {
  plugin: string;
  service: string;
  version: number;
  methods: string[];
}

/** Canonical portable paths, with no URL decoding or filesystem normalization. */
export function isPluginAssetPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.normalize('NFC')
    && !/[\\:%?#<>"|*\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value)
    && value.split('/').every(part => !!part && part !== '.' && part !== '..'
      && !/[. ]$/.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

const declarationName = (value: unknown): value is string => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const positiveInteger = (value: unknown, max = Number.MAX_SAFE_INTEGER): boolean => Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max;
const exactFields = (value: Record<string, unknown>, fields: string[]): boolean => Object.keys(value).every(key => fields.includes(key));

function validatePageDeclarations(manifest: Record<string, unknown>, issues: PluginManifestIssue[]): void {
  if (manifest.ui === undefined) return;
  const invalid = (path: string, message: string) => pushIssue(issues, path, message, 'PLUGIN_UI_MANIFEST_INVALID');
  const ui = manifest.ui;
  if (!isRecord(ui) || !exactFields(ui, ['bridgeVersion', 'assetDirectory', 'storefrontPages', 'adminPages'])) {
    invalid('ui', 'ui must contain only supported declarations'); return;
  }
  if (ui.bridgeVersion !== 1) invalid('ui.bridgeVersion', 'bridgeVersion must be 1');
  const directory = ui.assetDirectory;
  if (!isPluginAssetPath(directory)) invalid('ui.assetDirectory', 'assetDirectory must be a normalized package-relative directory');
  else {
    const lower = directory.toLowerCase();
    const entry = typeof manifest.entryModule === 'string' ? manifest.entryModule.toLowerCase().replace(/\\/g, '/') : '';
    const serverDirectory = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : entry;
    const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
    if (['migrations', 'meta-inf', ...(serverDirectory ? [serverDirectory] : [])].some(tree => overlaps(lower, tree)))
      invalid('ui.assetDirectory', 'UI assets must be outside the server entry, migrations and META-INF trees');
  }
  for (const surface of ['storefrontPages', 'adminPages'] as const) {
    const pages = ui[surface];
    if (!Array.isArray(pages) || pages.length > 20) { invalid(`ui.${surface}`, 'Each surface requires an array of at most 20 pages'); continue; }
    const ids = new Set<string>(), paths = new Set<string>();
    pages.forEach((page, index) => {
      const location = `ui.${surface}[${index}]`;
      const storefront = surface === 'storefrontPages';
      if (!isRecord(page) || !exactFields(page, ['id', 'path', 'entry', 'title', ...(storefront ? ['placements', 'requiresLogin'] : [])])) {
        invalid(location, 'Page must contain only supported fields'); return;
      }
      if (!declarationName(page.id) || ids.has(page.id)) invalid(`${location}.id`, 'Page ID must be a unique declaration name within its surface');
      if (typeof page.id === 'string') ids.add(page.id);
      if (typeof page.path !== 'string' || !/^(?:\/|\/[a-z][a-z0-9-]*(?:\/[a-z][a-z0-9-]*)*)$/.test(page.path) || paths.has(page.path))
        invalid(`${location}.path`, 'Page path must be a unique literal lowercase route within its surface');
      if (typeof page.path === 'string') paths.add(page.path);
      if (!isPluginAssetPath(page.entry) || !page.entry.endsWith('.html')) invalid(`${location}.entry`, 'Page entry must be a relative HTML asset');
      if (!isRecord(page.title) || !exactFields(page.title, ['en', 'zh-Hans', 'zh-Hant'])
        || ['en', 'zh-Hans', 'zh-Hant'].some(locale => {
          const text = (page.title as Record<string, unknown>)[locale];
          return typeof text !== 'string' || !text.trim() || [...text].length > 80 || /[<>\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(text);
        })) invalid(`${location}.title`, 'Page titles require 1-80 plain-text characters in all three locales');
      if (storefront) {
        if (typeof page.requiresLogin !== 'boolean') invalid(`${location}.requiresLogin`, 'requiresLogin must be a boolean');
        if (!Array.isArray(page.placements) || page.placements.some(item => !['header-nav', 'account-menu', 'footer'].includes(item))
          || new Set(page.placements).size !== page.placements.length) invalid(`${location}.placements`, 'placements must contain unique supported navigation placements');
      }
    });
  }
}

function validateTaskAndServiceDeclarations(manifest: Record<string, unknown>, issues: PluginManifestIssue[]): void {
  if (manifest.repairBootstrap !== undefined) {
    const bootstrap = manifest.repairBootstrap;
    const invalid = (path: string, message: string) => pushIssue(issues, path, message, 'PLUGIN_TASK_DECLARATION_INVALID');
    if (!isRecord(bootstrap)) {
      invalid('repairBootstrap', 'repairBootstrap must be a task identity object');
    } else {
      for (const key of Object.keys(bootstrap)) {
        if (!['name', 'version'].includes(key)) invalid(`repairBootstrap.${key}`, 'Unknown repair bootstrap field');
      }
      if (!declarationName(bootstrap.name)) invalid('repairBootstrap.name', 'Invalid declaration name');
      if (!positiveInteger(bootstrap.version)) invalid('repairBootstrap.version', 'Version must be a positive integer');
      if (!Array.isArray(manifest.tasks) || !manifest.tasks.some(task => isRecord(task)
        && task.name === bootstrap.name && task.version === bootstrap.version)) {
        invalid('repairBootstrap', 'Repair bootstrap must exactly match a declared task name and version');
      }
    }
  }
  for (const field of ['tasks', 'services', 'serviceDependencies'] as const) {
    const declarations = manifest[field];
    if (declarations === undefined) continue;
    const code = field === 'tasks' ? 'PLUGIN_TASK_DECLARATION_INVALID' : 'PLUGIN_SERVICE_DEPENDENCY_INVALID';
    const invalid = (path: string, message: string) => pushIssue(issues, path, message, code);
    if (!Array.isArray(declarations) || declarations.length > 32) { invalid(field, `${field} must contain at most 32 declarations`); continue; }
    const identities = new Set<string>();
    declarations.forEach((item, index) => {
      const location = `${field}[${index}]`;
      const fields = field === 'tasks' ? ['name', 'version', 'concurrency', 'maxAttempts', 'maxRuntimeSeconds', 'onFinalFailure']
        : field === 'services' ? ['name', 'version', 'methods'] : ['plugin', 'service', 'version', 'methods'];
      if (!isRecord(item) || !exactFields(item, fields)) { invalid(location, 'Declaration must contain only supported fields'); return; }
      const identityParts = field === 'serviceDependencies' ? [item.plugin, item.service, item.version] : [item.name, item.version];
      if (!positiveInteger(identityParts[identityParts.length - 1]) || identityParts.slice(0, -1).some(part => typeof part !== 'string')) {
        invalid(location, 'Declaration identity requires string names and a positive integer version');
      } else {
        const identity = identityParts.join(':');
        if (identities.has(identity)) invalid(location, 'Declaration identity must be unique');
        identities.add(identity);
      }
      if (field === 'serviceDependencies') {
        if (typeof item.plugin !== 'string' || !isSlug(item.plugin) || item.plugin === manifest.slug || !declarationName(item.service))
          invalid(location, 'Dependency requires an explicit other provider slug and a service name');
      } else if (!declarationName(item.name)) invalid(`${location}.name`, 'Invalid declaration name');
      if (field === 'tasks') {
        for (const [key, cap] of [['concurrency', 16], ['maxAttempts', 20], ['maxRuntimeSeconds', 600]] as const)
          if (!positiveInteger(item[key], cap)) invalid(`${location}.${key}`, `${key} must be an integer from 1 to ${cap}`);
        if (item.onFinalFailure !== undefined && (!isRecord(item.onFinalFailure)
          || !exactFields(item.onFinalFailure, ['maxRuntimeSeconds']) || !positiveInteger(item.onFinalFailure.maxRuntimeSeconds, 60)))
          invalid(`${location}.onFinalFailure`, 'Final failure hook runtime must be an integer from 1 to 60 seconds');
      } else {
        const methods = item.methods;
        if (!Array.isArray(methods) || !methods.length || methods.length > 32) { invalid(`${location}.methods`, 'methods must contain 1-32 unique declarations'); return; }
        const names = new Set<string>();
        methods.forEach((method, methodIndex) => {
          const name = field === 'services' && isRecord(method) ? method.name : method;
          if (!declarationName(name) || names.has(name)) invalid(`${location}.methods[${methodIndex}]`, 'Method names must be valid and unique');
          if (typeof name === 'string') names.add(name);
          if (field === 'services' && (!isRecord(method) || !exactFields(method, ['name', 'idempotencyRequired', 'schema'])
            || typeof method.idempotencyRequired !== 'boolean' || !isPluginAssetPath(method.schema)
            || !method.schema.startsWith('services/') || !method.schema.endsWith('.json')))
            invalid(`${location}.methods[${methodIndex}]`, 'Method requires idempotencyRequired and a normalized services/*.json schema path');
        });
      }
    });
  }
}

export function pluginDatabaseDeclarationIsValid(value: unknown): value is PluginDatabaseDeclaration {
  if (!isRecord(value) || value.apiVersion !== 1 || !Array.isArray(value.migrations)
    || Object.keys(value).some(key => !['apiVersion', 'migrations'].includes(key))) return false;
  const ids = new Set<string>(), paths = new Set<string>();
  return value.migrations.every((item, index) => {
    if (!isRecord(item) || Object.keys(item).some(key => !['id', 'order', 'path', 'sha256'].includes(key))
      || typeof item.id !== 'string' || !item.id || /[\u0000\uD800-\uDFFF]/u.test(item.id)
      || item.order !== index + 1 || typeof item.path !== 'string'
      || !/^migrations\/[A-Za-z0-9][A-Za-z0-9_.-]*\.sql$/.test(item.path) || item.path.includes('..')
      || typeof item.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(item.sha256)
      || ids.has(item.id) || paths.has(item.path)) return false;
    ids.add(item.id); paths.add(item.path); return true;
  });
}

export interface PluginApiVersionRange {
  min?: string;
  max?: string;
  exact?: string;
}

export interface PluginLifecycleDeclaration {
  onInstall?: boolean;
  onEnable?: boolean;
  onDisable?: boolean;
  onUninstall?: boolean;
  onUpgrade?: boolean;
}

export interface PluginManifest {
  schemaVersion: 1;
  slug: string;
  name: string;
  version: string;
  description: string;
  category?: PluginCategory;
  runtimeType: PluginRuntimeType;
  /**
   * The runtime ABI expected by an executable in-process plugin.
   *
   * Required for `internal-fastify` plugins so the host can reject packages
   * built for another plugin runtime before loading their entry module.
   */
  hostProtocol?: PluginHostProtocol;
  entryModule?: string;
  permissions: string[];
  /** Explicit plugin-owned administrator actions; grants use actions:<action>. */
  adminActions?: string[];
  author?: string;
  authorUrl?: string;
  license?: string;
  homepage?: string;
  repository?: string;
  icon?: string;
  screenshots?: string[];
  minApiVersion?: string;
  sdkVersion?: string;
  requiredApiVersion?: PluginApiVersionRange;
  dependencies?: Record<string, string>;
  tags?: string[];
  configSchema?: Record<string, unknown>;
  contracts?: PluginContractDeclaration[];
  requiredScopes?: string[];
  subscriptions?: EventSubscription[];
  lifecycle?: PluginLifecycleDeclaration;
  database?: PluginDatabaseDeclaration;
  ui?: PluginUiDeclaration;
  tasks?: PluginTaskDeclaration[];
  /** Omission forbids administrator bootstrap, including for a task named repair.v1. */
  repairBootstrap?: PluginRepairBootstrapDeclaration;
  services?: PluginServiceDeclaration[];
  serviceDependencies?: PluginServiceDependencyDeclaration[];
}

export interface PluginManifestIssue {
  path: string;
  message: string;
  code: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isSemver(value: string): boolean {
  return /^\d+\.\d+\.\d+$/.test(value);
}

function isApiVersion(value: string): boolean {
  return /^v\d+$/.test(value) || isSemver(value);
}

function isSlug(value: string): boolean {
  return /^[a-z][a-z0-9-]{0,30}[a-z0-9]$/.test(value);
}

function isUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function pushIssue(issues: PluginManifestIssue[], path: string, message: string, code: string): void {
  issues.push({ path, message, code });
}

const manifestFields = new Set([
  'schemaVersion', 'slug', 'name', 'version', 'description', 'category',
  'runtimeType', 'hostProtocol', 'entryModule', 'permissions', 'adminActions', 'author',
  'authorUrl', 'license', 'homepage', 'repository', 'icon', 'screenshots',
  'minApiVersion', 'sdkVersion', 'requiredApiVersion', 'dependencies', 'tags',
  'configSchema', 'contracts', 'requiredScopes', 'subscriptions', 'lifecycle', 'database',
  'trustLevel', 'capabilities', 'webhooks',
  'ui', 'tasks', 'repairBootstrap', 'services', 'serviceDependencies',
]);

function rejectUnknown(
  issues: PluginManifestIssue[], value: Record<string, unknown>,
  allowed: ReadonlySet<string>, path: string,
): void {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      const field = path ? `${path}.${key}` : key;
      pushIssue(issues, field, `${field} is not supported`, 'UNKNOWN_MANIFEST_FIELD');
    }
  }
}

function validateApiVersionRange(
  issues: PluginManifestIssue[],
  value: unknown,
  path: string
): void {
  if (!isRecord(value)) {
    pushIssue(issues, path, `${path} must be an object`, 'INVALID_VERSION_REQUIREMENT');
    return;
  }

  const range = value as PluginApiVersionRange;
  rejectUnknown(issues, value, new Set(['min', 'max', 'exact']), path);
  const hasValue = range.min !== undefined || range.max !== undefined || range.exact !== undefined;

  if (!hasValue) {
    pushIssue(issues, path, `${path} must include at least one of min, max, or exact`, 'INVALID_VERSION_REQUIREMENT');
  }

  (['min', 'max', 'exact'] satisfies Array<keyof PluginApiVersionRange>).forEach((key) => {
    const version = range[key];
    if (version !== undefined && (typeof version !== 'string' || !isApiVersion(version))) {
      pushIssue(
        issues,
        `${path}.${key}`,
        `${path}.${key} must be a valid API version string`,
        'INVALID_VERSION_REQUIREMENT'
      );
    }
  });
}

export function getPluginManifestIssues(manifest: unknown): PluginManifestIssue[] {
  const issues: PluginManifestIssue[] = [];

  if (!isRecord(manifest)) {
    return [{
      path: 'manifest.json',
      message: 'manifest.json must be a JSON object',
      code: 'INVALID_MANIFEST',
    }];
  }

  rejectUnknown(issues, manifest, manifestFields, '');
  validatePageDeclarations(manifest, issues);
  validateTaskAndServiceDeclarations(manifest, issues);

  if (manifest.database !== undefined && !pluginDatabaseDeclarationIsValid(manifest.database)) {
    pushIssue(issues, 'database', 'Invalid plugin migration declaration', 'PLUGIN_MIGRATION_MANIFEST_INVALID');
  }

  if (manifest.schemaVersion !== 1) {
    pushIssue(issues, 'schemaVersion', 'schemaVersion must be 1', 'INVALID_SCHEMA_VERSION');
  }

  if (typeof manifest.slug !== 'string' || !manifest.slug) {
    pushIssue(issues, 'slug', 'slug is required', 'INVALID_MANIFEST');
  } else if (!isSlug(manifest.slug)) {
    pushIssue(issues, 'slug', 'slug must use lowercase letters, numbers, and hyphens only', 'INVALID_SLUG');
  }

  if (typeof manifest.name !== 'string' || !manifest.name.trim()) {
    pushIssue(issues, 'name', 'name is required', 'INVALID_MANIFEST');
  }

  if (typeof manifest.version !== 'string' || !manifest.version) {
    pushIssue(issues, 'version', 'version is required', 'INVALID_MANIFEST');
  } else if (!isSemver(manifest.version)) {
    pushIssue(issues, 'version', 'version must use strict semver (MAJOR.MINOR.PATCH)', 'INVALID_VERSION_FORMAT');
  }

  if (typeof manifest.description !== 'string') {
    pushIssue(issues, 'description', 'description is required', 'INVALID_MANIFEST');
  }

  if (manifest.runtimeType !== 'internal-fastify') {
    pushIssue(
      issues,
      'runtimeType',
      'runtimeType must be "internal-fastify"',
      'INVALID_RUNTIME_TYPE'
    );
  }

  if (manifest.trustLevel !== undefined) {
    pushIssue(
      issues,
      'trustLevel',
      'Core decides the trust tier; manifest trustLevel is not allowed',
      'MANIFEST_TRUST_LEVEL_NOT_ALLOWED'
    );
  }

  if (manifest.runtimeType === 'internal-fastify') {
    if (manifest.hostProtocol === undefined) {
      pushIssue(
        issues,
        'hostProtocol',
        'hostProtocol is required for internal-fastify plugins',
        'MISSING_HOST_PROTOCOL'
      );
    } else if (manifest.hostProtocol !== INTERNAL_FASTIFY_HOST_PROTOCOL) {
      pushIssue(
        issues,
        'hostProtocol',
        `hostProtocol must be "${INTERNAL_FASTIFY_HOST_PROTOCOL}" for internal-fastify plugins`,
        'UNSUPPORTED_HOST_PROTOCOL'
      );
    }
  }

  if (manifest.adminActions !== undefined && (!Array.isArray(manifest.adminActions)
    || manifest.adminActions.length > 100 || new Set(manifest.adminActions).size !== manifest.adminActions.length
    || manifest.adminActions.some(action => typeof action !== 'string' || action.length > 96
      || !/^[a-z][a-z0-9]*(?:[.-][a-z][a-z0-9]*){0,7}$/.test(action)))) {
    pushIssue(issues, 'adminActions', 'Administrator actions must be unique bounded action names', 'INVALID_PERMISSIONS');
  }
  if (!Array.isArray(manifest.permissions)) {
    pushIssue(issues, 'permissions', 'permissions must be an array of strings', 'INVALID_PERMISSIONS');
  } else {
    manifest.permissions.forEach((permission, index) => {
      if (typeof permission !== 'string') {
        pushIssue(issues, `permissions[${index}]`, 'permission values must be strings', 'INVALID_PERMISSIONS');
      }
    });
  }

  if (manifest.runtimeType === 'internal-fastify') {
    if (typeof manifest.entryModule !== 'string' || !manifest.entryModule.trim()) {
      pushIssue(issues, 'entryModule', 'entryModule is required for internal-fastify plugins', 'MISSING_ENTRY_MODULE');
    }
  }

  if (manifest.category !== undefined && !PLUGIN_CATEGORIES.includes(manifest.category as PluginCategory)) {
    pushIssue(issues, 'category', `category must be one of: ${PLUGIN_CATEGORIES.join(', ')}`, 'INVALID_CATEGORY');
  }

  if (manifest.license !== undefined && (typeof manifest.license !== 'string' || !manifest.license.trim())) {
    pushIssue(issues, 'license', 'license must be a non-empty string', 'INVALID_MANIFEST');
  }

  if (manifest.homepage !== undefined && (typeof manifest.homepage !== 'string' || !isUrl(manifest.homepage))) {
    pushIssue(issues, 'homepage', 'homepage must be a valid http(s) URL', 'INVALID_MANIFEST');
  }

  if (manifest.repository !== undefined && (typeof manifest.repository !== 'string' || !isUrl(manifest.repository))) {
    pushIssue(issues, 'repository', 'repository must be a valid http(s) URL', 'INVALID_MANIFEST');
  }

  if (manifest.minApiVersion !== undefined && (typeof manifest.minApiVersion !== 'string' || !isApiVersion(manifest.minApiVersion))) {
    pushIssue(issues, 'minApiVersion', 'minApiVersion must be a valid API version string', 'INVALID_MANIFEST');
  }

  if (manifest.sdkVersion !== undefined && (typeof manifest.sdkVersion !== 'string' || !isSemver(manifest.sdkVersion))) {
    pushIssue(issues, 'sdkVersion', 'sdkVersion must use strict semver (MAJOR.MINOR.PATCH)', 'INVALID_MANIFEST');
  }

  if (manifest.requiredApiVersion !== undefined) {
    validateApiVersionRange(issues, manifest.requiredApiVersion, 'requiredApiVersion');
  }

  if (manifest.capabilities !== undefined) {
    pushIssue(issues, 'capabilities', 'capabilities has been removed; use contracts instead', 'MANIFEST_FIELD_REMOVED');
  }

  if (manifest.contracts !== undefined) {
    if (!Array.isArray(manifest.contracts)) {
      pushIssue(issues, 'contracts', 'contracts must be an array', 'INVALID_CONTRACTS');
    } else {
      manifest.contracts.forEach((contract, index) => {
        const contractName = isRecord(contract) ? String(contract.name) : '';
        const contractVersion = (PLUGIN_CONTRACT_VERSIONS as Record<string, number | undefined>)[contractName];
        if (!isRecord(contract) || contractVersion === undefined || contract.version !== contractVersion) {
          pushIssue(issues, `contracts[${index}]`, 'payment requires version 2; other contracts require version 1', 'INVALID_CONTRACTS');
        } else {
          rejectUnknown(issues, contract, new Set(['name', 'version']), `contracts[${index}]`);
        }
      });
    }
  }

  const contracts = Array.isArray(manifest.contracts) ? manifest.contracts : [];
  const category = typeof manifest.category === 'string' ? manifest.category : undefined;
  const categoryVersion = category ? (PLUGIN_CONTRACT_VERSIONS as Record<string, number | undefined>)[category] : undefined;
  if (category && categoryVersion !== undefined && !contracts.some((contract) => isRecord(contract) && contract.name === category && contract.version === categoryVersion)) {
    pushIssue(issues, 'contracts', `${category} category requires its version ${categoryVersion} contract`, 'MISSING_CATEGORY_CONTRACT');
  }
  if (manifest.category && manifest.category !== 'integration' && contracts.length === 0) {
    pushIssue(issues, 'contracts', `${manifest.category} category requires a contract declaration`, 'MISSING_CATEGORY_CONTRACT');
  }
  const singleProviderContracts = contracts.filter((contract) => isRecord(contract) && ['tax', 'fulfillment', 'notification'].includes(String(contract.name)));
  if (singleProviderContracts.length > 1) pushIssue(issues, 'contracts', 'only one single-provider contract may be declared', 'MANIFEST_MULTIPLE_SINGLE_PROVIDER_CONTRACTS');

  if (manifest.requiredScopes !== undefined && !isStringArray(manifest.requiredScopes)) {
    pushIssue(issues, 'requiredScopes', 'requiredScopes must be an array of strings', 'INVALID_REQUIRED_SCOPES');
  }

  if (manifest.tags !== undefined && !isStringArray(manifest.tags)) {
    pushIssue(issues, 'tags', 'tags must be an array of strings', 'INVALID_MANIFEST');
  }

  if (manifest.screenshots !== undefined && !isStringArray(manifest.screenshots)) {
    pushIssue(issues, 'screenshots', 'screenshots must be an array of strings', 'INVALID_MANIFEST');
  }

  if (manifest.dependencies !== undefined) {
    if (!isRecord(manifest.dependencies)) {
      pushIssue(issues, 'dependencies', 'dependencies must be an object', 'INVALID_MANIFEST');
    } else {
      for (const [name, range] of Object.entries(manifest.dependencies)) {
        if (!/^(?:@[^/\s]+\/)?[a-z0-9][a-z0-9._-]*$/.test(name)
          || typeof range !== 'string' || !/^(?:\^|~|>=|<=|>|<)?\d+\.\d+\.\d+$/.test(range)) {
          pushIssue(issues, `dependencies.${name}`, `dependencies.${name} must be a package name with a semver range`, 'INVALID_DEPENDENCY');
        }
      }
    }
  }

  if (manifest.configSchema !== undefined) {
    for (const issue of parsePluginConfigSchema(manifest.configSchema).issues) {
      pushIssue(issues, issue.path, `${issue.path}: ${issue.message}`, 'INVALID_CONFIG_SCHEMA');
    }
  }

  if (manifest['webhooks'] !== undefined) {
    pushIssue(issues, 'webhooks', 'webhooks has been removed; use subscriptions', 'MANIFEST_FIELD_REMOVED');
  }
  if (manifest.subscriptions !== undefined) {
    if (!Array.isArray(manifest.subscriptions)) {
      pushIssue(issues, 'subscriptions', 'subscriptions must be an array', 'INVALID_SUBSCRIPTIONS');
    } else {
      const seen = new Set<string>();
      manifest.subscriptions.forEach((declaration, index) => {
        if (!isRecord(declaration) || !isEventVersion(declaration.type, declaration.version)
          || Object.keys(declaration).some((key) => key !== 'type' && key !== 'version')) {
          pushIssue(issues, `subscriptions[${index}]`, 'only known event types and supported versions are allowed', 'INVALID_SUBSCRIPTIONS');
          return;
        }
        const key = `${declaration.type}:${declaration.version}`;
        if (seen.has(key)) pushIssue(issues, `subscriptions[${index}]`, 'duplicate subscription', 'INVALID_SUBSCRIPTIONS');
        seen.add(key);
      });
    }
  }

  if (manifest.lifecycle !== undefined) {
    if (!isRecord(manifest.lifecycle)) {
      pushIssue(issues, 'lifecycle', 'lifecycle must be an object', 'INVALID_LIFECYCLE');
    } else {
      const lifecycle = manifest.lifecycle as Record<string, unknown>;
      PLUGIN_LIFECYCLE_HOOKS.forEach((hookName) => {
        const value = lifecycle[hookName];
        if (value !== undefined && typeof value !== 'boolean') {
          pushIssue(issues, `lifecycle.${hookName}`, `${hookName} must be a boolean`, 'INVALID_LIFECYCLE');
        }
      });
      rejectUnknown(issues, lifecycle, new Set(PLUGIN_LIFECYCLE_HOOKS), 'lifecycle');
    }
  }

  return issues;
}

export function isPluginManifest(manifest: unknown): manifest is PluginManifest {
  return getPluginManifestIssues(manifest).length === 0;
}
