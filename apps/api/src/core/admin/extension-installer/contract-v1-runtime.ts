import { createHash } from 'crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '@/config/database';
import { applyNormalizedPluginWebhook } from '@/core/payment/plugin-webhook';
import { cachedTrafficRules, registerTrafficCrawlerTokens, clearTrafficCrawlerTokens } from '@/core/traffic/service';
import { classifyTraffic, type TrafficAcquisition } from '@/core/traffic/traffic-core';

type JsonObject = Record<string, unknown>;

type ContractMigration = {
  id: string;
  sql: string;
};

type ContractRoute = {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
  handler(request: FastifyRequest, reply: FastifyReply): unknown;
};

type PaymentDriver = {
  createSession?(input: JsonObject): Promise<unknown> | unknown;
  verifySession?(sessionId: string): Promise<unknown> | unknown;
  capture?(input: JsonObject): Promise<unknown> | unknown;
  refund?(input: JsonObject): Promise<unknown> | unknown;
  handleWebhook?(input: JsonObject): Promise<unknown> | unknown;
};

export type ContractV1Runtime = {
  manifest: {
    id: string;
    version: string;
    contract: 'v1';
  };
  migrations?: ContractMigration[];
  register(ctx: JsonObject): void;
};

type RuntimeOptions = {
  slug: string;
  installationId: string;
  config: JsonObject;
};

const services = new Map<string, unknown>();
type EventHandler = (payload: unknown) => Promise<unknown> | unknown;
const eventHandlers = new Map<string, Map<string, Set<EventHandler>>>();

/** What an installation keeps when a storefront reports a crawler's page request (see the traffic service). */
type CrawlerTokenProvider = () => Promise<readonly string[]>;
const crawlerTokenProviders = new Map<string, CrawlerTokenProvider>();
const crawlerTokensOwner = (installationId: string): string => `plugin:${installationId}`;

export async function dispatchContractV1Event(
  installationId: string,
  eventType: string,
  payload: unknown,
): Promise<number> {
  const handlers = eventHandlers.get(installationId)?.get(eventType);
  if (!handlers || handlers.size === 0) return 0;
  await Promise.all([...handlers].map((handler) => handler(payload)));
  return handlers.size;
}

export function clearContractV1EventHandlers(installationId: string): void {
  eventHandlers.delete(installationId);
  // What the installation kept crawlers as goes with it.
  if (crawlerTokenProviders.delete(installationId)) clearTrafficCrawlerTokens(crawlerTokensOwner(installationId));
}

function checksum(sql: string): string {
  return createHash('sha256').update(sql).digest('hex');
}

function settingValue(slug: string, config: JsonObject, key: string): unknown {
  if (Object.prototype.hasOwnProperty.call(config, key)) return config[key];
  const prefix = `${slug}.`;
  const unprefixed = key.startsWith(prefix) ? key.slice(prefix.length) : key;
  return config[unprefixed];
}

export function isContractV1Runtime(value: unknown): value is ContractV1Runtime {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ContractV1Runtime>;
  return candidate.manifest?.contract === 'v1' && typeof candidate.register === 'function';
}

async function ensureMigrationLedger(): Promise<void> {
  await prisma.$executeRawUnsafe(`
    CREATE TABLE IF NOT EXISTS plugin_runtime_migrations (
      plugin_slug TEXT NOT NULL,
      migration_id TEXT NOT NULL,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (plugin_slug, migration_id)
    )
  `);
}

export async function runContractV1Migrations(
  slug: string,
  migrations: ContractMigration[] = [],
): Promise<void> {
  if (migrations.length === 0) return;
  await ensureMigrationLedger();

  for (const migration of migrations) {
    const expectedChecksum = checksum(migration.sql);
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SELECT pg_advisory_xact_lock(hashtext($1))', slug);
      const existing = await tx.$queryRawUnsafe<Array<{ checksum: string }>>(
        'SELECT checksum FROM plugin_runtime_migrations WHERE plugin_slug = $1 AND migration_id = $2',
        slug,
        migration.id,
      );
      if (existing[0]) {
        if (existing[0].checksum !== expectedChecksum) {
          throw new Error(`PLUGIN_MIGRATION_DRIFT:${slug}:${migration.id}`);
        }
        return;
      }

      await tx.$executeRawUnsafe(migration.sql);
      await tx.$executeRawUnsafe(
        'INSERT INTO plugin_runtime_migrations (plugin_slug, migration_id, checksum) VALUES ($1, $2, $3)',
        slug,
        migration.id,
        expectedChecksum,
      );
    });
  }
}

function registerPaymentDriver(app: FastifyInstance, driver: PaymentDriver, pluginSlug: string): void {
  if (driver.createSession) {
    app.post('/api/payments/create-session', async (request, reply) => {
      const body = (request.body || {}) as JsonObject;
      const amount = Number(body.amount || 0);
      const result = await driver.createSession!({
        orderId: String(body.orderId || ''),
        amountMinor: Math.round(amount * 100),
        currency: String(body.currency || 'USD'),
        successUrl: body.successUrl,
        cancelUrl: body.cancelUrl,
        idempotencyKey: body.idempotencyKey,
        metadata: body.metadata && typeof body.metadata === 'object' ? body.metadata : {},
      });
      return reply.send({ success: true, data: result });
    });
  }

  if (driver.verifySession) {
    app.get('/api/payments/verify-session', async (request, reply) => {
      const { sessionId } = request.query as { sessionId?: string };
      if (!sessionId) return reply.code(400).send({ success: false, error: 'sessionId is required' });
      return reply.send({ success: true, data: await driver.verifySession!(sessionId) });
    });
    app.get('/api/payments/verify/:sessionId', async (request, reply) => {
      const { sessionId } = request.params as { sessionId: string };
      return reply.send({ success: true, data: await driver.verifySession!(sessionId) });
    });
  }

  if (driver.handleWebhook) {
    app.post('/api/payments/webhook', async (request, reply) => {
      const result = await driver.handleWebhook!({
        headers: request.headers,
        payload: request.body || {},
      });
      if (result && typeof result === 'object') {
        await applyNormalizedPluginWebhook(pluginSlug, result as Record<string, unknown>);
      }
      return reply.send({ success: true, data: result });
    });
  }
}

export async function registerContractV1Runtime(
  app: FastifyInstance,
  runtime: ContractV1Runtime,
  options: RuntimeOptions,
): Promise<void> {
  await runContractV1Migrations(options.slug, runtime.migrations);
  clearContractV1EventHandlers(options.installationId);

  const context: JsonObject = {
    db: {
      execute: (sql: string) => prisma.$executeRawUnsafe(sql),
      query: <Row extends JsonObject>(sql: string) => prisma.$queryRawUnsafe<Row[]>(sql),
    },
    settings: {
      get: (key: string) => settingValue(options.slug, options.config, key),
      set: async (key: string, value: unknown) => {
        const prefix = `${options.slug}.`;
        const normalizedKey = key.startsWith(prefix) ? key.slice(prefix.length) : key;
        options.config[normalizedKey] = value;
        await prisma.pluginInstallation.update({
          where: { id: options.installationId },
          data: { configJson: options.config },
        });
      },
    },
    logger: {
      info: (message: string, data?: unknown) => console.info(`[plugin:${options.slug}] ${message}`, data || ''),
      warn: (message: string, data?: unknown) => console.warn(`[plugin:${options.slug}] ${message}`, data || ''),
      error: (message: string, data?: unknown) => console.error(`[plugin:${options.slug}] ${message}`, data || ''),
    },
    events: {
      subscribe: (eventType: string, handler: EventHandler) => {
        let installationHandlers = eventHandlers.get(options.installationId);
        if (!installationHandlers) {
          installationHandlers = new Map();
          eventHandlers.set(options.installationId, installationHandlers);
        }
        let handlers = installationHandlers.get(eventType);
        if (!handlers) {
          handlers = new Set();
          installationHandlers.set(eventType, handlers);
        }
        handlers.add(handler);
        return () => handlers!.delete(handler);
      },
      publish: async () => undefined,
    },
    registerRoute: (route: ContractRoute) => {
      app.route({
        method: route.method,
        url: route.path,
        handler: route.handler,
      });
    },
    registerDriver: (kind: string, driver: PaymentDriver) => {
      if (kind === 'payment') registerPaymentDriver(app, driver, options.slug);
    },
    // The crawlers whose page requests the plugin wants kept when a storefront reports one; asked
    // when a report is judged. A plugin that answers nothing, or fails, changes nothing.
    registerCrawlerTokens: (provider: CrawlerTokenProvider) => {
      crawlerTokenProviders.set(options.installationId, provider);
      registerTrafficCrawlerTokens(crawlerTokensOwner(options.installationId), provider);
    },
    registerJob: () => undefined,
    registerAdminUI: () => undefined,
    registerStorefrontSlot: () => undefined,
    exposeService: (name: string, service: unknown) => services.set(name, service),
    useService: (name: string) => services.get(name),
    core: {
      // The core's own decision on which channel a visit came from, by the rules in force — the
      // decision its traffic report makes, offered to a plugin that reports on traffic.
      traffic: {
        channelOf: async (visit: Partial<TrafficAcquisition>): Promise<string> =>
          classifyTraffic({
            referrerHost: visit.referrerHost ?? null,
            utmSource: visit.utmSource ?? null,
            utmMedium: visit.utmMedium ?? null,
            utmCampaign: visit.utmCampaign ?? null,
            clickIds: visit.clickIds ?? [],
            ...(visit.landingPath === undefined ? {} : { landingPath: visit.landingPath }),
          }, await cachedTrafficRules()),
      },
    },
  };

  runtime.register(context);
}
