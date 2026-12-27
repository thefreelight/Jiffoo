import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { dependencyProbe } from '@/infra/dependency-probe';
import { createWorkerProgress, currentOperationStage, withOperationStage } from '@/infra/operation-stage';
import { createRouteLatencyRecorder } from '@/infra/route-latency';
import traceContextPlugin, { getTraceId } from '@/core/logger/trace-context';
import { logger } from '@/core/logger/logger';
import { readinessCheck, livenessCheck } from '@/utils/health-check';
import { declareErrorSchemas } from '@/utils/error-schemas';
import { ApiError, sendMappedError } from '@/utils/api-errors';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('preserves the declared readiness report through the global 503 serializer', async () => {
  const app = Fastify();
  declareErrorSchemas(app);
  const report = { status: 'not_ready', checks: { database: true, redis: false } };
  const schema = { response: { 503: { type: 'object', additionalProperties: true } } };
  app.get('/health/ready', { schema }, async (_, reply) => reply.code(503).send(report));
  app.get('/business', { schema }, async (_, reply) =>
    reply.code(503).send({ success: false, error: { code: 'SHARED_PROTECTION_UNAVAILABLE', message: 'Unavailable' } }));
  try {
    const probe = await app.inject('/health/ready');
    expect(probe.statusCode).toBe(503);
    expect(probe.json()).toEqual(report);
    const business = await app.inject('/business');
    expect(business.statusCode).toBe(503);
    expect(business.json()).toMatchObject({ success: false, error: { code: 'SHARED_PROTECTION_UNAVAILABLE' } });
  } finally { await app.close(); }
});

it('requires both dependencies, distinguishes worker cache readiness, and recovers independently of liveness', async () => {
  const ready = { status: 'ok' as const, latency_ms: 1 };
  const unavailable = { status: 'error' as const, latency_ms: 1 };
  const working = () => Promise.resolve(ready);
  const failing = () => Promise.resolve(unavailable);
  const probes = { database: working, redis: working, workerRedis: working };
  expect(await readinessCheck('api', probes)).toEqual({ status: 'ok', checks: { database: true, redis: true } });
  expect(await readinessCheck('api', { ...probes, redis: failing })).toEqual({ status: 'not_ready', checks: { database: true, redis: false } });
  expect(livenessCheck().status).toBe('ok');
  expect(await readinessCheck('api', { ...probes, database: failing })).toEqual({ status: 'not_ready', checks: { database: false, redis: true } });
  expect(await readinessCheck('worker', { ...probes, workerRedis: failing })).toEqual({ status: 'not_ready', checks: { database: true, redis: false } });
  expect(await readinessCheck('worker', probes)).toEqual({ status: 'ok', checks: { database: true, redis: true } });
});

it('does not let repeated timed-out health probes queue more operations', async () => {
  vi.useFakeTimers();
  let finish!: (value: boolean) => void;
  const check = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
  const probe = dependencyProbe(check, 25);
  const first = probe();
  expect(probe()).toBe(first);
  await vi.advanceTimersByTimeAsync(25);
  expect(await first).toMatchObject({ status: 'error', error: 'Probe timed out' });
  expect(await probe()).toMatchObject({ status: 'error', error: 'Probe still pending' });
  expect(check).toHaveBeenCalledTimes(1);
  finish(true);
  await vi.advanceTimersByTimeAsync(0);
  check.mockResolvedValueOnce(true);
  expect(await probe()).toMatchObject({ status: 'ok' });
});

it('correlates concurrent requests through an async handler and measures route templates only', async () => {
  const app = Fastify();
  const routeLatency = createRouteLatencyRecorder();
  await app.register(traceContextPlugin, { routeLatency });
  app.get('/p/:id', async () => { await new Promise(resolve => setImmediate(resolve)); return { trace: getTraceId() }; });
  try {
    const replies = await Promise.all(['first-request', 'second-request'].map((id, n) => app.inject({
      url: `/p/private-${n}?key=secret`, headers: { 'x-request-id': id },
    })));
    replies.forEach((response, n) => {
      const id = ['first-request', 'second-request'][n];
      expect(response.headers['x-request-id']).toBe(id);
      expect(response.headers['x-trace-id']).toBe(id);
      expect(response.json()).toEqual({ trace: id });
    });
    const data = routeLatency.drain();
    expect(data.rows).toEqual([expect.objectContaining({ route: '/p/:id', method: 'GET', statusClass: '2xx', count: 2 })]);
    expect(data.rows[0].counts.reduce((a, b) => a + b, 0)).toBe(2);
    expect(JSON.stringify(data)).not.toMatch(/private|secret|first-request|second-request/);
  } finally { await app.close(); }
});

it('records one safe completion for thrown and explicitly mapped server errors', async () => {
  const app = Fastify({ logger: false });
  const log = vi.spyOn(logger, 'log').mockReturnValue(logger);
  await app.register(traceContextPlugin);
  app.setErrorHandler((error, _request, reply) => sendMappedError(reply, error));
  app.post('/failure/:id', async () => { throw new Error('private-error-sentinel'); });
  app.get('/unavailable', async (_request, reply) =>
    sendMappedError(reply, new ApiError('DATABASE_UNAVAILABLE')));
  try {
    const response = await app.inject({
      method: 'POST',
      url: '/failure/private-path-sentinel?key=private-query-sentinel',
      headers: { 'x-request-id': 'failure-fixture', authorization: 'Bearer private-header-sentinel',
        'user-agent': 'private-agent-sentinel' },
      payload: { secret: 'private-body-sentinel' },
    });
    const unavailable = await app.inject({ url: '/unavailable', headers: { 'x-request-id': 'dependency-fixture' } });
    expect(response.statusCode).toBe(500);
    expect(unavailable.statusCode).toBe(503);
    expect(log.mock.calls).toEqual([
      ['error', 'Access Log', expect.objectContaining({
        event: 'api_request_completed', requestId: 'failure-fixture', route: '/failure/:id',
        statusCode: 500, durationMs: expect.any(Number), errorCode: 'INTERNAL_SERVER_ERROR',
      })],
      ['error', 'Access Log', expect.objectContaining({
        event: 'api_request_completed', requestId: 'dependency-fixture', route: '/unavailable',
        statusCode: 503, durationMs: expect.any(Number), errorCode: 'DATABASE_UNAVAILABLE',
      })],
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/private-\w+-sentinel/);
  } finally { await app.close(); }
});

it('separates running, successful, and failed Worker progress without recording job payloads', async () => {
  const progress = createWorkerProgress();
  let complete!: () => void;
  const running = progress.run('payment.round', async () => {
    await new Promise<void>(resolve => { complete = resolve; });
    expect(currentOperationStage()).toBe('payment.round');
    await withOperationStage('payment.claim', async () => {
      await Promise.resolve();
      expect(currentOperationStage()).toBe('payment.claim');
    });
    expect(currentOperationStage()).toBe('payment.round');
  });
  expect(progress.snapshot()['payment.round']).toMatchObject({ inFlight: 1, completed: 0, lastSuccessAt: null });
  complete();
  await running;
  await expect(progress.run('payment.round', async () => { throw new Error('private context'); })).rejects.toThrow('private context');
  expect(progress.snapshot()['payment.round']).toMatchObject({ inFlight: 0, completed: 2, failed: 1, lastSuccessAt: expect.any(String) });
  expect(JSON.stringify(progress.snapshot())).not.toContain('private context');
});
