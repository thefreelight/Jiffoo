import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { attributionV1Methods, isEventVersion, promotionV1Methods, refundV1Methods } from '@jiffoo/shared';
import { digitalDeliveryByteLimit, digitalDeliveryV1Methods } from '@jiffoo/shared';
import { consumeDigitalDelivery, isDigitalDeliveryInvocation } from './digital-delivery-scope';
import { ApiError } from '@/utils/api-errors';
import { identityV1Methods, fulfillmentV1Methods, notificationV3Methods, paymentV2Methods, shippingV1Methods, taxV1Methods, PLUGIN_CONTRACT_VERSIONS, type PluginContext, type PluginEntryModule, type EventSubscription, type PluginEvent, type PluginEventHandler } from '@jiffoo/shared';
import { redactPluginText } from '@/core/extensions/shared/config-crypto';
import { decodePaymentWebhook, PAYMENT_WEBHOOK_WIRE_LIMIT } from './payment-webhook-wire';
import { assertNoLegacyPluginMigrations } from './plugin-module-loader';
import { createPluginDatabase, withPluginDatabaseHandler } from './plugin-database';
import { ContractCallError } from '@/core/extensions/runtime/contract-errors';
import { getPluginTimeoutMs, PLUGIN_REGISTER_TIMEOUT_MS } from '@/core/extensions/runtime/gateway-protection';
import { createTaskApi, withInstallationTaskHandler } from '@/core/plugins/tasks';
import { createStorageApi } from '@/core/plugin-storage/service';
import { prisma } from '@/config/database';
import { assertTaskOperation } from '@/core/plugins/tasks';
import { hostCapabilityAdapters } from '@/core/extensions/host-capabilities/service';
import { publishServiceRegistrations, registerServiceMethod, serviceBusinessError, serviceCoreError, type ServiceMethodSchemas, type ServiceRegistrationTable } from '@/core/extensions/runtime/service-runtime';
import type { PluginTaskDeclaration, PluginTasks, TaskHandlerOptions, PluginServiceCall, PluginServiceDeclaration, ServiceResult, PaidOrder } from '@jiffoo/shared';

type JsonObject = Record<string, unknown>;
type RuntimeOptions = {
  getVariants?: PluginContext['commerce']['products']['getVariants'];
  customers?: PluginContext['customers'];
  slug: string; installationId: string; generation: bigint; zipHash: string; version: string; config: JsonObject; configSchema?: unknown;
  declaredContracts: Array<{ name: string; version: number }>; subscriptions: EventSubscription[]; tasks?: PluginTaskDeclaration[];
  declaredServices?: PluginServiceDeclaration[];
  serviceSchemas?: Map<string, ServiceMethodSchemas>;
  callService?: (request: PluginServiceCall) => Promise<ServiceResult<unknown>>;
  listPaidOrders?: (request: { from: string; to: string; cursor?: string | null; limit?: number }) => Promise<{ items: PaidOrder[]; nextCursor: string | null; from: string; to: string }>;
};
const contractMethods = { refund: refundV1Methods, payment: paymentV2Methods, shipping: shippingV1Methods, tax: taxV1Methods, fulfillment: fulfillmentV1Methods, digitalDelivery: digitalDeliveryV1Methods, notification: notificationV3Methods, identity: identityV1Methods, attribution: attributionV1Methods, promotion: promotionV1Methods } as const;
const requiredMethods: Record<keyof typeof contractMethods, string[]> = { refund: ['describe', 'request', 'queryByRequestKey'], payment: ['describe', 'createSession', 'queryByRequestKey'], shipping: ['quote'], tax: ['calculate'], fulfillment: ['createFulfillment'], digitalDelivery: ['prepare', 'release'], notification: ['send', 'verifyReceipt'], identity: ['describe', 'authorize', 'complete'], attribution: ['describe', 'resolve'], promotion: ['qualify'] };
const eventHandlers = new Map<string, Map<string, PluginEventHandler>>();

export async function invokeEventHandler(installationId: string, event: PluginEvent): Promise<void> {
  const handler = eventHandlers.get(installationId)?.get(`${event.type}:${event.version}`);
  if (!handler) throw new Error(`Event handler missing for ${installationId}/${event.type}:${event.version}`);
  await handler(event);
}
export function hasEventHandler(installationId: string, eventType: string, version: number): boolean {
  return eventHandlers.get(installationId)?.has(`${eventType}:${version}`) ?? false;
}
export function clearContractV1EventHandlers(installationId: string): void { eventHandlers.delete(installationId); }
export async function registerContractV1Runtime(app: FastifyInstance, runtime: PluginEntryModule, options: RuntimeOptions): Promise<{
  publish: () => void;
  handlers: ReadonlyMap<string, PluginEventHandler>;
  taskHandlers: ReadonlyMap<string, { handler: Parameters<PluginTasks['handle']>[2]; options: TaskHandlerOptions }>;
  serviceRegistrations: ServiceRegistrationTable;
}> {
  assertNoLegacyPluginMigrations(runtime);
  const handlers = new Map<string, PluginEventHandler>();
  const taskHandlers = new Map<string, { handler: Parameters<PluginTasks['handle']>[2]; options: TaskHandlerOptions }>();
  const serviceRegistrations: ServiceRegistrationTable = new Map();
  let registering = true;
  const implemented = new Set<string>();
  const redact = (value: unknown) => redactPluginText(typeof value === 'string' ? value : JSON.stringify(value) ?? String(value), options.config, options);
  const context: PluginContext = {
    authorization: { require: action => prisma.$transaction(async tx => {
      const scope = await assertTaskOperation(tx, options.installationId);
      await hostCapabilityAdapters().requirePluginAction(tx, options.installationId, scope.principal, action);
    }) },
    storage: createStorageApi(options.installationId),
    plugin: { slug: options.slug, installationId: options.installationId, version: options.version }, config: Object.freeze({ ...options.config }),
    database: createPluginDatabase(options.slug, options.installationId),
    tasks: createTaskApi(options.installationId, (name, version, handler, policy) => {
      const declaration = options.tasks?.find(d => d.name === name && d.version === version);
      const key = `${name}:${version}`;
      if (!registering || !declaration || typeof handler !== 'function' || !policy || taskHandlers.has(key)
        || declaration.concurrency !== policy.concurrency || declaration.maxAttempts !== policy.maxAttempts || declaration.maxRuntimeSeconds !== policy.maxRuntimeSeconds
        || !!declaration.onFinalFailure !== !!policy.onFinalFailure || declaration.onFinalFailure && (declaration.onFinalFailure.maxRuntimeSeconds !== policy.onFinalFailure?.maxRuntimeSeconds || typeof policy.onFinalFailure.handler !== 'function')
        || policy.onFinalFailure && Object.keys(policy.onFinalFailure).some(k => !['maxRuntimeSeconds','handler'].includes(k))
        || Object.keys(policy).some(k => !['concurrency', 'maxAttempts', 'maxRuntimeSeconds', 'onFinalFailure'].includes(k))) throw new ApiError('PLUGIN_TASK_DECLARATION_INVALID');
      taskHandlers.set(key, { handler, options: Object.freeze({ ...policy, ...(policy.onFinalFailure ? { onFinalFailure: Object.freeze({ ...policy.onFinalFailure }) } : {}) }) });
    }),
    logger: {
      info: (message, data) => { if (!isDigitalDeliveryInvocation()) console.info(`[plugin:${options.slug}] ${redact(message)}`, data === undefined ? '' : redact(data)); },
      warn: (message, data) => { if (!isDigitalDeliveryInvocation()) console.warn(`[plugin:${options.slug}] ${redact(message)}`, data === undefined ? '' : redact(data)); },
      error: (message, data) => { if (!isDigitalDeliveryInvocation()) console.error(`[plugin:${options.slug}] ${redact(message)}`, data === undefined ? '' : redact(data)); },
    },
    http: { route: (route) => app.route({ method: route.method as any, url: route.path, handler: (request, reply) => withInstallationTaskHandler(options.installationId, options.generation, options.zipHash, () => withPluginDatabaseHandler(options.slug, options.installationId, () => route.handler(request, reply))) }) },
    events: { subscribe: (eventType, version, handler) => {
      const key = `${eventType}:${version}`;
      if (!registering || !isEventVersion(eventType, version) || typeof handler !== 'function') throw new Error(`Invalid event registration ${key}`);
      if (!options.subscriptions.some((entry) => entry.type === eventType && entry.version === version)) throw new Error(`Undeclared event subscription ${key}`);
      if (handlers.has(key)) throw new Error(`Duplicate event handler ${key}`);
      handlers.set(key, event => withInstallationTaskHandler(options.installationId, options.generation, options.zipHash, () => withPluginDatabaseHandler(options.slug, options.installationId, () => handler(event as any))));
    } },
    contracts: { implement: (name, version, implementation) => {
      if (!(name in contractMethods) || version !== (PLUGIN_CONTRACT_VERSIONS as Record<string, number | undefined>)[name]) throw new Error(`Unsupported contract ${name} v${version}`);
      if (!options.declaredContracts.some((contract) => contract.name === name && contract.version === version)) throw new Error(`Plugin implements undeclared contract ${name} v${version}`);
      const methods = contractMethods[name as keyof typeof contractMethods];
      for (const method of requiredMethods[name as keyof typeof contractMethods]) {
        const label = name === 'payment' ? 'Payment' : name;
        if (typeof implementation[method] !== 'function') throw new Error(`${label} v${version} contract requires ${method}`);
      }
      implemented.add(`${name}:v${version}`);
      for (const [method, handler] of Object.entries(implementation)) {
        if (!(method in methods) || typeof handler !== 'function') throw new Error(`Unknown ${name} v${version} method ${method}`);
        if (name === 'digitalDelivery') {
          app.post(`/__contracts/${name}/v${version}/${method}`, async (_request, reply) => {
            const input = consumeDigitalDelivery(options.installationId, options.generation, method);
            if (!input) return reply.code(404).send();
            try {
              const output = await withPluginDatabaseHandler(options.slug, options.installationId, () => handler(input));
              const body = JSON.stringify(output);
              if (body === undefined || Buffer.byteLength(body) > digitalDeliveryByteLimit) return reply.code(502).send();
              return reply.type('application/json').send(body);
            } catch {
              return reply.code(502).send();
            }
          });
          continue;
        }
        const webhook = (name === 'payment' || name === 'refund') && method === 'handleWebhook';
        app.post(`/__contracts/${name}/v${version}/${method}`, webhook ? { bodyLimit: PAYMENT_WEBHOOK_WIRE_LIMIT } : {}, async (request: FastifyRequest, reply: FastifyReply) => {
          try {
            return reply.send(await withInstallationTaskHandler(options.installationId, options.generation, options.zipHash, () => withPluginDatabaseHandler(options.slug, options.installationId, () => handler(webhook ? decodePaymentWebhook(request.body) : request.body))));
          } catch (error) {
            return reply.code(500).send({ error: redact(error instanceof Error ? error.message : String(error)) });
          }
        });
      }
    } },
    // The core-mediated service contract of G4. A provider registers its
    // methods here; a consumer calls another plugin's method through Core.
    services: {
      provide: (service, version, methods) => {
        const declaration = options.declaredServices?.find(entry => entry.name === service && entry.version === version);
        if (!registering || !declaration) throw new Error(`Plugin provides undeclared service ${service} v${version}`);
        const declared = new Set(declaration.methods.map(method => method.name));
        for (const name of Object.keys(methods)) {
          if (!declared.has(name)) throw new Error(`Plugin provides undeclared method ${service}.v${version}.${name}`);
        }
        for (const name of declared) {
          if (typeof methods[name] !== 'function') throw new Error(`Plugin declared but did not provide ${service}.v${version}.${name}`);
          const method = declaration.methods.find(entry => entry.name === name)!;
          const schemas = options.serviceSchemas?.get(`${service}.v${version}.${name}`);
          if (!schemas) throw new Error(`Service ${service}.v${version}.${name} has no readable schema`);
          registerServiceMethod(serviceRegistrations, { service, version, method: name, idempotencyRequired: method.idempotencyRequired, schemas }, methods[name]);
        }
      },
      call: (request: PluginServiceCall) => {
        if (isDigitalDeliveryInvocation()) {
          return Promise.resolve(serviceCoreError('PLUGIN_SERVICE_PERMISSION_DENIED', 'Digital delivery does not authorize plugin service calls'));
        }
        if (!options.callService) return Promise.resolve(serviceCoreError('PLUGIN_SERVICE_DEPENDENCY_INVALID', 'This runtime cannot call a service'));
        return options.callService(request);
      },
      businessError: (error) => serviceBusinessError(error),
    },
    // The permissioned commerce read of G4-R.
    customers: {
      lookup: async request => {
        if (!options.customers) throw new ApiError('PLUGIN_SERVICE_DEPENDENCY_INVALID');
        return options.customers.lookup(request);
      },
      search: async request => {
        if (!options.customers) throw new ApiError('PLUGIN_SERVICE_DEPENDENCY_INVALID');
        return options.customers.search(request);
      },
    },
    commerce: {
      fulfillment: {
        start: async input => {
          const execution = await prisma.$transaction(async tx => {
            if (!options.declaredContracts.some(entry => entry.name === 'fulfillment')) throw new ApiError('FORBIDDEN');
            const scope = await assertTaskOperation(tx, options.installationId);
            await hostCapabilityAdapters().requirePluginAction(tx, options.installationId, scope.principal, 'commerce.fulfillment.start');
            return hostCapabilityAdapters().startFulfillment(tx, options, input);
          });
          await hostCapabilityAdapters().invalidateFulfillmentOrder(input.orderId);
          return execution;
        },
        observe: async input => {
          const observation = await prisma.$transaction(async tx => {
            if (!options.declaredContracts.some(entry => entry.name === 'fulfillment')) throw new ApiError('FORBIDDEN');
            const scope = await assertTaskOperation(tx, options.installationId);
            await hostCapabilityAdapters().requirePluginAction(tx, options.installationId, scope.principal, 'commerce.fulfillment.observe');
            return hostCapabilityAdapters().observeFulfillment(tx, options, input);
          });
          if (observation.disposition === 'APPLIED') await hostCapabilityAdapters().invalidateFulfillmentOrder(input.orderId);
          return observation;
        },
      },
      purchase: {
        propose: request => prisma.$transaction(async tx => {
          const scope = await assertTaskOperation(tx, options.installationId);
          if (scope.principal?.type !== 'customer') throw new ApiError('FORBIDDEN');
          return hostCapabilityAdapters().proposePurchase(tx, options.installationId, options.generation, scope.principal.id, request);
        }),
      },
      promotions: {
        publish: request => prisma.$transaction(async tx => {
          if (!options.declaredContracts.some(entry => entry.name === 'promotion' && entry.version === 1)) {
            throw new ApiError('PLUGIN_SERVICE_DEPENDENCY_INVALID');
          }
          const scope = await assertTaskOperation(tx, options.installationId);
          await hostCapabilityAdapters().requirePluginAction(tx, options.installationId, scope.principal, 'commerce.promotions.publish');
          return hostCapabilityAdapters().publishPromotion(tx, { id: options.installationId, generation: options.generation }, request);
        }),
      },
      products: {
        getVariants: async request => {
          if (!options.getVariants) throw new ApiError('PLUGIN_SERVICE_DEPENDENCY_INVALID');
          return options.getVariants(request);
        },
      },
      orders: {
        listPaid: async (request) => {
          if (!options.listPaidOrders) throw new ApiError('PLUGIN_SERVICE_DEPENDENCY_INVALID');
          return options.listPaidOrders(request);
        },
      },
    },
  };
  // A plugin that never resolves its registration must not hold the caller forever.
  const registerTimeoutMs = Math.min(PLUGIN_REGISTER_TIMEOUT_MS, getPluginTimeoutMs(options.config));
  let registerTimer: NodeJS.Timeout | undefined;
  try {
    const registration = (async () => runtime.register(context))();
    await Promise.race([
      registration,
      new Promise<never>((_, reject) => {
        registerTimer = setTimeout(() => reject(new ContractCallError('PLUGIN_TIMEOUT', 'Plugin registration timed out')), registerTimeoutMs);
      }),
    ]);
  } finally {
    if (registerTimer) clearTimeout(registerTimer);
    registering = false;
  }
  for (const contract of options.declaredContracts) if (!implemented.has(`${contract.name}:v${contract.version}`)) throw new Error(`Plugin declared but did not implement contract ${contract.name} v${contract.version}`);
  for (const entry of options.subscriptions) if (!handlers.has(`${entry.type}:${entry.version}`)) throw new Error(`Plugin declared but did not register event ${entry.type}:${entry.version}`);
  for (const entry of options.tasks ?? []) if (!taskHandlers.has(`${entry.name}:${entry.version}`)) throw new ApiError('PLUGIN_TASK_DECLARATION_INVALID');
  return {
    publish: () => {
      eventHandlers.set(options.installationId, handlers);
      publishServiceRegistrations(options.installationId, serviceRegistrations);
    },
    handlers, taskHandlers, serviceRegistrations,
  };
}
