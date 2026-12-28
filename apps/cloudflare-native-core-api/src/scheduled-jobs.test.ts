import { describe, expect, it, vi } from 'vitest';
import { dispatchNativeRoute, type NativeRouteHandler } from './route-dispatcher';
import { runNamedScheduledJobs, type NamedScheduledJob } from './scheduled-jobs';

vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));

const { NATIVE_ROUTE_HANDLERS, NATIVE_SCHEDULED_JOBS } = await import('./index');

describe('runNamedScheduledJobs', () => {
  it('maps each fulfilled and rejected job to its declared name without positional drift', async () => {
    const jobs: NamedScheduledJob<{ tag: string }>[] = [
      { name: 'alpha', run: async (env) => ({ ok: env.tag, seq: 1 }) },
      { name: 'beta', run: async () => { throw new Error('beta exploded'); } },
      { name: 'gamma', run: async () => ({ processed: 3 }) },
    ];

    const report = await runNamedScheduledJobs(jobs, { tag: 'prod' });

    expect(report).toEqual({
      alpha: { ok: 'prod', seq: 1 },
      beta: { error: 'beta exploded' },
      gamma: { processed: 3 },
    });
  });

  it('rejects duplicate scheduled job names instead of silently overwriting log entries', async () => {
    const jobs: NamedScheduledJob<Record<string, never>>[] = [
      { name: 'dup', run: async () => 1 },
      { name: 'dup', run: async () => 2 },
    ];

    await expect(runNamedScheduledJobs(jobs, {})).rejects.toThrow('Duplicate scheduled job name: dup');
  });

  it('binds all 22 production scheduled jobs with unique names and matching handlers', () => {
    const names = NATIVE_SCHEDULED_JOBS.map((job) => job.name);
    expect(names).toHaveLength(22);
    expect(new Set(names).size).toBe(names.length);

    // Regression guard: previously positional destructuring shifted 14/18 keys
    // (e.g. bossCatalog was logged under odooShipments). Verify each key points
    // to its intended handler.
    const byName = new Map(NATIVE_SCHEDULED_JOBS.map((job) => [job.name, job.run.toString()]));
    expect(byName.get('checkout')).toContain('processCheckoutOutbox');
    expect(byName.get('creatorCrmAutopilot')).toContain('processNativeCreatorCrmAutopilot');
    expect(byName.get('email')).toContain('processNativeEmailOutbox');
    expect(byName.get('odooCatalog')).toContain('processScheduledOdooCatalogSync');
    expect(byName.get('bossCatalog')).toContain('processScheduledBossCatalogSync');
    expect(byName.get('odooShipments')).toContain('processNativeOdooShipmentPoll');
    expect(byName.get('domesticShipments')).toContain('processNativeDomesticShipmentTracking');
    expect(byName.get('odooHandOvers')).toContain('processNativeExternalOrderRetries');
    expect(byName.get('refundFollowUps')).toContain('processNativePendingRefunds');
    expect(byName.get('jobs')).toContain('processNativeJobsSync');
    expect(byName.get('walletReservations')).toContain('expireNativeWalletReservations');
    expect(byName.get('currencyReservations')).toContain('expireNativeCurrencyReservations');
    expect(byName.get('creditGrants')).toContain('expireRemoteRadarCreditGrants');
    expect(byName.get('resumeExtraction')).toContain('processPendingRemoteRadarResumeDocuments');
    expect(byName.get('videoTasks')).toContain('processNativeVideoTasks');
    expect(byName.get('toolDiscovery')).toContain('processScheduledToolDiscovery');
    expect(byName.get('staleReservations')).toContain('releaseStaleInventoryReservations');
    expect(byName.get('bossOrders')).toContain('syncBossOrderStatuses');
    expect(byName.get('bossOrderMails')).toContain('catchUpEsimIssuedMails');
    expect(byName.get('gameStats')).toContain('processNativeGameStats');
    expect(byName.get('pluginModules')).toContain('runNativePluginModuleWork');
    expect(byName.get('growthJobs')).toContain('runPaidGrowthJobs');
  });
});

describe('dispatchNativeRoute', () => {
  it('short-circuits on the first non-null response and preserves order', async () => {
    const called: string[] = [];
    const handlers: NativeRouteHandler<{ path: string }>[] = [
      {
        name: 'first',
        domain: 'core',
        handle: () => {
          called.push('first');
          return null;
        },
      },
      {
        name: 'second',
        domain: 'commerce',
        handle: async () => {
          called.push('second');
          return new Response('matched-second', { status: 201 });
        },
      },
      {
        name: 'third',
        domain: 'admin',
        handle: vi.fn(() => {
          called.push('third');
          return new Response('never');
        }),
      },
    ];

    const res = await dispatchNativeRoute(handlers, { path: '/test' });
    expect(res?.status).toBe(201);
    expect(await res?.text()).toBe('matched-second');
    expect(called).toEqual(['first', 'second']);
  });

  it('keeps unique route names and critical precedence invariants in NATIVE_ROUTE_HANDLERS', () => {
    const names = NATIVE_ROUTE_HANDLERS.map((handler) => handler.name);
    expect(new Set(names).size).toBe(names.length);

    // Critical precedence invariants documented in index.ts
    expect(names.indexOf('health')).toBe(0);
    expect(names.indexOf('products-search')).toBeLessThan(names.indexOf('d1-snapshot-read'));
    expect(names.indexOf('native-plugin-modules')).toBe(names.length - 1);
  });
});
