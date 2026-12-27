import '../../src/core/logger/production-console';
import { once } from 'node:events';
import Fastify from 'fastify';
import { logger } from '../../src/core/logger/logger';
import traceContextPlugin from '../../src/core/logger/trace-context';
import { ApiError, sendMappedError } from '../../src/utils/api-errors';
import { createRouteLatencyRecorder } from '../../src/infra/route-latency';

console.info('Startup message\nwith a newline');
console.error(JSON.stringify({ event: 'plugin_process_failure', context: 'unhandledRejection', slug: 'probe' }));
console.warn('Console warning');
console.debug('Console debug');
console.log('Console log');
logger.level = 'debug';
logger.info('Request message', { requestId: 'compose-request', orderId: 'compose-order' });
logger.error(new Error('Logged failure'));
logger.warn('Winston warning');
logger.debug('Winston debug');
async function finish() {
  const app = Fastify();
  await app.register(traceContextPlugin, { routeLatency: createRouteLatencyRecorder() });
  app.setErrorHandler((error, _request, reply) => sendMappedError(reply, error));
  app.get('/fixture/ok', async () => ({ success: true }));
  app.get('/fixture/unavailable', async (_request, reply) =>
    sendMappedError(reply, new ApiError('DATABASE_UNAVAILABLE')));
  app.post('/fixture/:id', async () => { throw new Error('private-error-sentinel'); });
  const success = await app.inject('/fixture/ok');
  if (success.statusCode !== 200) throw new Error('Expected a successful request');
  const response = await app.inject({
    method: 'POST',
    url: '/fixture/private-path-sentinel?key=private-query-sentinel',
    headers: { 'x-request-id': 'request-fixture', authorization: 'Bearer private-header-sentinel',
      cookie: 'secret=private-cookie-sentinel', 'user-agent': 'private-agent-sentinel' },
    payload: { config: { secret: 'private-body-sentinel' } },
  });
  if (response.statusCode !== 500) throw new Error('Expected the mapped internal error');
  const unavailable = await app.inject('/fixture/unavailable');
  if (unavailable.statusCode !== 503) throw new Error('Expected the mapped dependency error');
  await app.close();
  if (logger.transports.some(transport => 'filename' in transport)) throw new Error('Production file transport is forbidden');
  const finished = once(logger, 'finish');
  logger.end();
  await finished;
}
void finish();
