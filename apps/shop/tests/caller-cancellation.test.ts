import { getEventListeners } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shopApi } from '../lib/core-transport';
import { listenOnUsablePort } from './helpers/mock-server-port';

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({
  headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.7' }),
}));

async function withCore(handler: RequestListener, run: () => Promise<void>) {
  const server = createServer(handler);
  try {
    const port = await listenOnUsablePort(server);
    vi.stubEnv('API_SERVICE_URL', `http://127.0.0.1:${port}`);
    await run();
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

function watchBodyRead() {
  const reading = Promise.withResolvers<void>();
  const realFetch = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (...args) => {
    const response = await realFetch(...args);
    const stream = response.body;
    if (stream) {
      const getReader = stream.getReader.bind(stream);
      vi.spyOn(stream, 'getReader').mockImplementation(() => {
        const reader = getReader();
        const read = reader.read.bind(reader);
        vi.spyOn(reader, 'read').mockImplementation(async () => {
          const chunk = await read();
          if (!chunk.done) reading.resolve();
          return chunk;
        });
        return reader;
      });
    }
    return response;
  });
  return reading.promise;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('Shop transport caller cancellation', () => {
  it('rejects an already aborted caller without dispatching a fetch', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const reason = new Error('Caller stopped before dispatch');
    await expect(shopApi('/orders/id', undefined, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it.each(['headers', 'body'] as const)('propagates a caller abort during %s and closes Core', async phase => {
    vi.stubEnv('CORE_EDGE_TIMEOUT_MS', '3000');
    vi.stubEnv('CORE_EDGE_BODY_TIMEOUT_MS', '3000');
    const caller = new AbortController();
    const reason = new DOMException('Caller deadline expired', 'TimeoutError');
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const received = Promise.withResolvers<void>();
    const closed = Promise.withResolvers<boolean>();
    const started = phase === 'body' ? watchBodyRead() : received.promise;
    const initialListeners = getEventListeners(caller.signal, 'abort');
    await withCore((_request, response) => {
      response.once('close', () => closed.resolve(!response.writableFinished));
      received.resolve();
      if (phase === 'body') response.write('partial');
    }, async () => {
      const result = shopApi('/orders/id', undefined, { signal: caller.signal })
        .then(value => ({ value }), error => ({ error }));
      await Promise.race([
        started,
        result.then(outcome => { throw new Error('Core exchange settled before the test could cancel', { cause: outcome }); }),
      ]);
      caller.abort(reason);
      const outcome = await result;
      expect('error' in outcome && outcome.error).toBe(reason);
      expect(await closed.promise).toBe(true);
      expect(logs).not.toHaveBeenCalled();
      expect(getEventListeners(caller.signal, 'abort')).toEqual(initialListeners);
    });
  });

  it.each(['header_timeout', 'body_timeout'] as const)('keeps %s distinct from a later caller abort', async phase => {
    vi.stubEnv('CORE_EDGE_TIMEOUT_MS', phase === 'header_timeout' ? '350' : '3000');
    vi.stubEnv('CORE_EDGE_BODY_TIMEOUT_MS', '350');
    const caller = new AbortController();
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    const closed = Promise.withResolvers<boolean>();
    await withCore((_request, response) => {
      response.once('close', () => closed.resolve(!response.writableFinished));
      if (phase === 'body_timeout') response.write('partial');
    }, async () => {
      const response = await shopApi('/orders/id', undefined, { signal: caller.signal });
      expect(caller.signal.aborted).toBe(false);
      caller.abort(new Error('Caller abort after the Core deadline'));
      expect(response.status).toBe(503);
      expect((await response.json()).error.code).toBe('SHOP_TEMPORARILY_UNAVAILABLE');
      expect(await closed.promise).toBe(true);
      expect(logs).toHaveBeenCalledTimes(1);
      expect(JSON.parse(logs.mock.calls[0][0]).reason).toBe(phase);
      expect(getEventListeners(caller.signal, 'abort')).toHaveLength(0);
    });
  });
});
