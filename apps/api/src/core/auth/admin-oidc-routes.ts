import type { FastifyInstance } from 'fastify';
import { ApiError, sendMappedError } from '@/utils/api-errors';
import { sendSuccess } from '@/utils/response';
import { createTypedReadResponses, errorResponseSchema } from '@/types/common-dto';
import { adminOidcConfig, redeemAdminOidc, startAdminOidc } from './admin-oidc';
import { authSchemas } from './schemas';
import { AuthService } from './service';

const randomString = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' };

export function registerAdminOidcRoutes(fastify: FastifyInstance) {
  fastify.get('/oidc', {
    schema: {
      tags: ['auth'], summary: 'Check administrator single sign-on availability',
      response: createTypedReadResponses({
        type: 'object', required: ['enabled'], additionalProperties: false,
        properties: { enabled: { type: 'boolean' } },
      }),
    },
  }, async (_, reply) => {
    reply.header('Cache-Control', 'no-store');
    return sendSuccess(reply, { enabled: Boolean(adminOidcConfig()) });
  });

  fastify.post('/oidc/start', {
    schema: {
      tags: ['auth'], summary: 'Start administrator single sign-on',
      response: {
        ...createTypedReadResponses({
          type: 'object', required: ['authorizationUrl', 'binding'], additionalProperties: false,
          properties: { authorizationUrl: { type: 'string' }, binding: randomString },
        }),
        429: errorResponseSchema, 503: errorResponseSchema,
      },
    },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const config = adminOidcConfig();
    if (!config) return sendMappedError(reply, new ApiError('FORBIDDEN'));
    try {
      return sendSuccess(reply, await startAdminOidc(config));
    } catch {
      request.log.warn('Admin OIDC transaction creation failed');
      return sendMappedError(reply, new ApiError('FORBIDDEN'));
    }
  });

  fastify.post<{ Body: Parameters<typeof redeemAdminOidc>[1] }>('/oidc/callback', {
    schema: {
      tags: ['auth'], summary: 'Exchange a bound authorization code for an administrator session',
      body: {
        type: 'object', required: ['state', 'binding', 'code'], additionalProperties: false,
        properties: {
          state: randomString, binding: randomString,
          code: { type: 'string', minLength: 1, maxLength: 4096 },
          iss: { type: 'string', minLength: 1, maxLength: 2048 },
        },
      },
      response: authSchemas.login.response,
    },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    const config = adminOidcConfig();
    if (!config) return sendMappedError(reply, new ApiError('FORBIDDEN'));
    try {
      const adminId = await redeemAdminOidc(config, request.body);
      return sendSuccess(reply, await AuthService.loginMappedAdmin(adminId));
    } catch {
      // Do not include request data, provider errors, or tokens in logs.
      request.log.warn('Admin OIDC sign-in failed');
      return sendMappedError(reply, new ApiError('FORBIDDEN'));
    }
  });
}
