import { prisma } from '@/config/database';
import { redisCache } from '@/core/cache/redis';
import { sharedProtection } from '@/infra/shared-protection';
import { dependencyProbe } from '@/infra/dependency-probe';
import { env } from '@/config/env';
import { getRuntimeBuildInfo } from './runtime-build-info';

// Build info injected at build time via environment variables
const BUILD_TIME = process.env.BUILD_TIME || new Date().toISOString();

export interface HealthCheckResult {
  status: 'ok' | 'degraded' | 'unhealthy';
  version: string;
  git_sha: string;
  build_time: string;
  environment: string;
  timestamp: string;
  uptime_seconds: number;
  checks: {
    database: ComponentHealth;
    redis: ComponentHealth;
    plugins: PluginHealth;
  };
}

export interface ComponentHealth {
  status: 'ok' | 'error';
  latency_ms?: number;
  error?: string;
}

export interface PluginHealth {
  loaded: number;
  failed: number;
  list?: string[];
}

const startTime = Date.now();

/**
 * Check database connectivity and measure latency
 */
const checkDatabase = dependencyProbe(async () => { await prisma.$queryRaw`SELECT 1`; return true; }, 1_500);

/**
 * Check Redis connectivity and measure latency
 */
const checkRedis = dependencyProbe(() => sharedProtection.ready(), 1_500);
const checkWorkerRedis = dependencyProbe(async () => {
  const [protection, cache] = await Promise.all([sharedProtection.ready(), redisCache.ping()]);
  return protection && cache;
}, 1_500);

/**
 * Check plugin loading status
 * Note: Plugin loader removed, health check now uses database
 */
export function checkPlugins(fastify: any): PluginHealth {
  // Plugin loader removed - plugins are managed via database
  // Health check is handled by plugin-runtime gateway
  return { loaded: 0, failed: 0 };
}

/**
 * Perform full health check
 */
export async function performHealthCheck(fastify?: any): Promise<HealthCheckResult> {
  const [dbHealth, redisHealth] = await Promise.all([
    checkDatabase(),
    checkRedis(),
  ]);

  const pluginHealth = fastify ? checkPlugins(fastify) : { loaded: 0, failed: 0 };

  // Determine overall status
  let status: 'ok' | 'degraded' | 'unhealthy' = 'ok';

  if (dbHealth.status === 'error') {
    status = 'unhealthy'; // DB is critical
  } else if (redisHealth.status === 'error' || pluginHealth.failed > 0) {
    status = 'degraded'; // This describes components; readiness separately gates serving traffic.
  }

  return {
    status,
    version: getRuntimeBuildInfo().appVersion,
    git_sha: getRuntimeBuildInfo().gitSha,
    build_time: BUILD_TIME,
    environment: env.NODE_ENV,
    timestamp: new Date().toISOString(),
    uptime_seconds: Math.floor((Date.now() - startTime) / 1000),
    checks: {
      database: dbHealth,
      redis: redisHealth,
      plugins: pluginHealth,
    },
  };
}

/**
 * Liveness check - only checks if process is alive
 * Used by the liveness endpoint.
 */
export function livenessCheck(): { status: 'ok'; timestamp: string } {
  return {
    status: 'ok',
    timestamp: new Date().toISOString(),
  };
}

/**
 * Readiness check - checks if app can serve traffic
 * Used by the readiness endpoint.
 */
export async function readinessCheck(kind: 'api' | 'worker' = 'api', probes = {
  database: checkDatabase, redis: checkRedis, workerRedis: checkWorkerRedis,
}): Promise<{
  status: 'ok' | 'not_ready';
  checks: { database: boolean; redis: boolean };
}> {
  const [dbHealth, redisHealth] = await Promise.all([
    probes.database(),
    kind === 'worker' ? probes.workerRedis() : probes.redis(),
  ]);

  const isReady = dbHealth.status === 'ok' && redisHealth.status === 'ok';

  return {
    status: isReady ? 'ok' : 'not_ready',
    checks: {
      database: dbHealth.status === 'ok',
      redis: redisHealth.status === 'ok',
    },
  };
}

