import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fork } from 'node:child_process';
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { once } from 'node:events';
import Redis from 'ioredis';
import { startWorkerRuntime } from '@/worker-runtime';
import { redisCache } from '@/core/cache/redis';
import { WORKER_LAST_BEAT_PREFIX, WORKER_LAST_BEAT_TTL_SECONDS } from '@/infra/worker-health';
import { createAdminWithToken, deleteTestUser } from '../helpers/auth';
import { createTestApp } from '../helpers/create-test-app';

describe('worker heartbeat and health', () => {
  const stops: Array<() => Promise<void>> = [];
  const userIds: string[] = [];
  async function clearHistory() {
    const client = new Redis(process.env.REDIS_URL!, { lazyConnect: true, maxRetriesPerRequest: 1 });
    await client.connect();
    try {
      const keys = await client.keys(`${WORKER_LAST_BEAT_PREFIX}*`);
      if (keys.length) await client.del(...keys);
    } finally { await client.quit(); }
  }
  beforeEach(clearHistory);

  afterEach(async () => {
    for (const stop of stops.reverse()) await stop();
    stops.length = 0;
    for (const id of userIds) await deleteTestUser(id);
    userIds.length = 0;
    await clearHistory();
  });

  async function startChild() {
    const child = fork(resolve('tests/helpers/worker-runtime-child.ts'), [], {
      execArgv: ['--import', 'tsx'],
      env: { ...process.env, DATABASE_URL: process.env.DATABASE_URL_TEST },
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    const exited = once(child, 'exit');
    let stopped: Promise<void> | undefined;
    const stop = () => stopped ??= (async () => {
      if (child.connected) child.send('stop');
      const [code] = await exited;
      expect(code).toBe(0);
    })();
    stops.push(stop);
    const info = await new Promise<{ instanceId: string; heartbeatKey: string; healthPort: number }>((accept, reject) => {
      child.once('message', (message) => accept(message as typeof info));
      child.once('error', reject);
      child.once('exit', (code) => reject(new Error(`Worker exited before ready: ${code}`)));
    });
    return { ...info, stop, child };
  }

  async function startAdmin() {
    await redisCache.connect();
    const app = await createTestApp({ disableRedis: false });
    stops.push(async () => {
      await app.close();
      await disconnectRedis();
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { user, token } = await createAdminWithToken();
    userIds.push(user.id);
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('Admin test API has no TCP address');
    const summary = async () => {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/admin/health/summary`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(200);
      return (await response.json()).data.worker;
    };
    return { summary };
  }

  async function disconnectRedis() {
    const client = redisCache.getRawClient();
    if (client.status === 'end') return;
    const closed = once(client, 'close');
    await redisCache.disconnect();
    await closed;
  }

  it('A: writes a complete heartbeat with a 30-second TTL and deletes it on stop', async () => {
    const runtime = await startWorkerRuntime({ healthPort: 0 });
    const stop = runtime.stop;
    stops.push(stop);
    const client = redisCache.getRawClient();
    const value = JSON.parse((await client.get(runtime.heartbeatKey))!);
    expect(value).toEqual({
      instanceId: runtime.instanceId, hostname: hostname(), pid: process.pid,
      startedAt: expect.any(String), lastBeatAt: expect.any(String),
    });
    expect(new Date(value.startedAt).toISOString()).toBe(value.startedAt);
    expect(new Date(value.lastBeatAt).getTime()).toBeGreaterThanOrEqual(new Date(value.startedAt).getTime());
    const ttl = await client.ttl(runtime.heartbeatKey);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(30);
    const historyKey = `${WORKER_LAST_BEAT_PREFIX}${runtime.instanceId}`;
    expect(await client.get(historyKey)).toBe(JSON.stringify(value));
    expect(await client.ttl(historyKey)).toBeGreaterThan(WORKER_LAST_BEAT_TTL_SECONDS - 60);
    await stop();
    stops.pop();
    await redisCache.connect();
    try {
      expect(await client.exists(runtime.heartbeatKey)).toBe(0);
      expect(JSON.parse((await client.get(historyKey))!).lastBeatAt).toBe(value.lastBeatAt);
    } finally {
      await redisCache.disconnect();
    }
  });

  it('B: concurrent worker processes have distinct heartbeats and authenticated Admin HTTP reports both', async () => {
    const admin = await startAdmin();
    expect(await admin.summary()).toEqual({ running: false, instances: 0, lastBeatAt: null });
    const [first, second] = await Promise.all([startChild(), startChild()]);
    expect(first.instanceId).not.toBe(second.instanceId);
    expect(first.heartbeatKey).not.toBe(second.heartbeatKey);
    const client = redisCache.getRawClient();
    const values = await client.mget(first.heartbeatKey, second.heartbeatKey);
    expect(values.every((value) => value !== null)).toBe(true);
    const latest = values.map((value) => JSON.parse(value!).lastBeatAt).sort().at(-1);
    expect(await admin.summary()).toEqual({ running: true, instances: 2, lastBeatAt: latest });
    await Promise.all([first.stop(), second.stop()]);
    expect(await admin.summary()).toEqual({ running: false, instances: 0, lastBeatAt: latest });
  });
  it('refreshes the 30-day record on the next heartbeat without changing the live-key TTL', async () => {
    const runtime = await startWorkerRuntime({ healthPort: 0 });
    stops.push(runtime.stop);
    const client = redisCache.getRawClient(), key = `${WORKER_LAST_BEAT_PREFIX}${runtime.instanceId}`;
    const first = JSON.parse((await client.get(key))!);
    await client.expire(key, 1);
    await vi.waitFor(async () => {
      expect(await client.ttl(key)).toBeGreaterThan(WORKER_LAST_BEAT_TTL_SECONDS - 60);
      expect(JSON.parse((await client.get(key))!).lastBeatAt).not.toBe(first.lastBeatAt);
    }, { timeout: 15_000, interval: 100 });
    expect(await client.ttl(runtime.heartbeatKey)).toBeLessThanOrEqual(30);
  }, 20_000);

  it('C: authenticated Admin HTTP reports no worker and remains available without Redis', async () => {
    const admin = await startAdmin();
    expect(await admin.summary()).toEqual({ running: false, instances: 0, lastBeatAt: null });
    await disconnectRedis();
    expect(await admin.summary()).toEqual({ running: false, instances: 0, lastBeatAt: null });
  });

  it('D: worker readiness and queue diagnostics are separate from liveness', async () => {
    const runtime = await startWorkerRuntime({ healthPort: 0 });
    stops.push(runtime.stop);
    const url = `http://127.0.0.1:${runtime.healthPort}`;
    const response = await fetch(`${url}/healthz`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'ok', instanceId: runtime.instanceId,
      tasks: ['eventDelivery', 'eventCleanup', 'notifications', 'unpaidOrders', 'paymentReconciliation', 'pluginRecovery', 'pluginTasks', 'privateFiles'],
      checks: { database: true, redis: true }, progress: { 'event.poll': { completed: expect.any(Number) }, 'worker.heartbeat': { lastSuccessAt: expect.any(String) } },
      pluginTaskOutcomes: { succeeded: expect.any(Number), retriesScheduled: expect.any(Number), failed: expect.any(Number),
        hookSettled: expect.any(Number), expired: expect.any(Number) } });
    const queues = await (await fetch(`${url}/health/queues`)).json();
    for (const queue of ['events', 'notifications', 'paymentReconciliation', 'pluginTasks', 'pluginTaskFinalFailures']) {
      expect(queues[queue]).toMatchObject({ due: expect.any(Number), capped: false });
      expect(queues[queue]).toHaveProperty('oldestDueAgeSeconds');
    }
    expect((await fetch(`${url}/other`)).status).toBe(404);
    expect((await fetch(`${url}/healthz`, { method: 'POST' })).status).toBe(404);
    await disconnectRedis();
    expect((await fetch(`${url}/healthz`)).status).toBe(503);
    expect((await fetch(`${url}/health/live`)).status).toBe(200);
    await redisCache.connect();
    expect((await fetch(`${url}/healthz`)).status).toBe(200);
    await runtime.stop();
    stops.pop();
    await expect(fetch(`${url}/healthz`)).rejects.toMatchObject({ cause: { code: 'ECONNREFUSED' } });
  });
});
