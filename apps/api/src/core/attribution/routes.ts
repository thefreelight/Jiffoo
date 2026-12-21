import type { FastifyInstance } from 'fastify';
import { createAttributionService } from './service';
import type { AttributionProviderPort } from '@/types/attribution-provider';
import { env } from '@/config/env';
import { createSuccessResponseSchema, errorResponseSchema } from '@/types/common-dto';
import { ApiError, sendMappedError } from '@/utils/api-errors';

export async function attributionRoutes(app: FastifyInstance, options: { attributionProvider: AttributionProviderPort }) {
  const { captureAttribution } = createAttributionService(options.attributionProvider);
  app.post<{ Params: { slug: string }; Body: { code: string; previousToken?: string } }>('/:slug/capture', {
    logLevel: 'silent',
    errorHandler(error, _request, reply) {
      return sendMappedError(reply, error.validation ? new ApiError('VALIDATION_ERROR') : error);
    },
    schema: { tags: ['attribution'], security: [], params: { type: 'object', additionalProperties: false, required: ['slug'], properties: { slug: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,99}$' } } }, body: { type: 'object', additionalProperties: false, required: ['code'], properties: { code: { type: 'string', minLength: 1, maxLength: 128 }, previousToken: { type: 'string', maxLength: 4096 } } }, response: { 200: createSuccessResponseSchema({ anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['token', 'expiresAt'], properties: { token: { type: 'string', maxLength: 4096 }, expiresAt: { type: 'string', format: 'date-time' } } }] }), 400: errorResponseSchema, 403: errorResponseSchema, 429: errorResponseSchema, 500: errorResponseSchema } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (request.headers.origin !== new URL(env.STOREFRONT_URL).origin) return reply.code(403).send({ success: false, error: { code: 'FORBIDDEN', message: 'Invalid request origin' } });
    return { success: true, data: await captureAttribution(request.params.slug, request.body.code, request.body.previousToken) };
  });
}
