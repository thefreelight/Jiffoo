import '../../src/core/logger/production-console';
import { once } from 'node:events';
import Fastify from 'fastify';
import { logger } from '../../src/core/logger/logger';
import { accessLogMiddleware, errorLogMiddleware } from '../../src/core/logger/middleware';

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
  app.addHook('onRequest', accessLogMiddleware);
  app.addHook('onError', errorLogMiddleware);
  app.post('/fixture/:id', async () => { throw new Error('Fixture failure'); });
  const response = await app.inject({
    method: 'POST',
    url: '/fixture/private-path-sentinel?key=private-query-sentinel',
    headers: { authorization: 'Bearer private-header-sentinel', cookie: 'secret=private-cookie-sentinel' },
    payload: { config: { secret: 'private-body-sentinel' } },
  });
  if (response.statusCode !== 500) throw new Error('Expected the request to visit the error hook');
  await app.close();
  if (logger.transports.some(transport => 'filename' in transport)) throw new Error('Production file transport is forbidden');
  const finished = once(logger, 'finish');
  logger.end();
  await finished;
}
void finish();
