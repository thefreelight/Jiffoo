import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import { digitalDeliveryByteLimit, digitalDeliveryOperations, type DigitalDeliveryOperation } from '@jiffoo/shared';
import { verifiedRequestSession } from '@/core/auth/middleware';
import { sharedProtection } from '@/infra/shared-protection';
import { createSuccessResponseSchema, errorResponseSchema } from '@/types/common-dto';
import { ApiError } from '@/utils/api-errors';
import { accessDigitalDelivery } from './digital-delivery';
import { assertGuestOrigin, guestOrderAccessDigest } from './service';

const entity = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const params = z.object({ orderId: entity, unitId: entity, operation: z.enum(digitalDeliveryOperations) }).strict();
const body = z.object({ payload: z.record(z.string(), z.unknown()) }).strict();

function deliveryFailure(reply: FastifyReply, status: number, code: string) {
  const message = status >= 500 ? 'Digital delivery is temporarily unavailable.'
    : status === 429 ? 'Too many digital delivery requests.'
    : status === 401 ? 'Valid credentials are required for digital delivery.'
    : status === 403 || status === 404 ? 'Digital delivery is not available for this request.'
    : 'Invalid digital delivery request.';
  return reply.code(status).send({ success: false, error: { code, message } });
}

export async function digitalDeliveryRoutes(app: FastifyInstance) {
  app.post<{ Params: { orderId: string; unitId: string; operation: DigitalDeliveryOperation } }>(
    '/orders/:orderId/fulfillment-units/:unitId/digital-delivery/:operation',
    {
      bodyLimit: digitalDeliveryByteLimit,
      config: { cache: { directive: 'no-store', etag: false } },
      schema: { tags: ['orders'], summary: 'Access protected digital delivery for one fulfillment unit',
        response: { 200: createSuccessResponseSchema({ type: 'object', additionalProperties: true }), 404: errorResponseSchema },
        security: [{ bearerAuth: [] }, { guestSessionCookie: [] }, { guestSessionHeader: [] }, { guestOrderCookie: [] }, { guestOrderHeader: [] }] },
      onRequest: async (_request, reply) => {
        reply.header('Cache-Control', 'private, no-store').header('Referrer-Policy', 'no-referrer')
          .header('X-Content-Type-Options', 'nosniff');
      },
      errorHandler(error, _request, reply) {
        const status = error.statusCode === 413 ? 413 : error.statusCode === 415 ? 415 : error.statusCode === 400 ? 400 : 503;
        return deliveryFailure(reply, status, status < 500 ? 'INVALID_DELIVERY_REQUEST' : 'DIGITAL_DELIVERY_UNAVAILABLE');
      },
    },
    async (request, reply) => {
      const refuse = (status: number, code: string) => deliveryFailure(reply, status, code);
      try {
        const account = verifiedRequestSession(request);
        const guest = request.headers.authorization === undefined ? guestOrderAccessDigest(request) : null;
        const actor = request.headers.authorization !== undefined
          ? account?.userId === request.user?.id && account?.expiresAt !== undefined
            ? { kind: 'ACCOUNT' as const, ...account, expiresAt: account.expiresAt } : null
          : guest ? { kind: 'GUEST' as const, access: guest } : null;
        if (!actor) return refuse(401, 'UNAUTHORIZED');
        assertGuestOrigin(request);
        const scope = params.safeParse(request.params);
        const parsed = body.safeParse(request.body);
        if (!scope.success || !parsed.success || request.url.includes('?')) return refuse(400, 'INVALID_DELIVERY_REQUEST');
        if (!(await sharedProtection.rate(`digital-delivery:ip:${request.ip}`, 60_000, 30)).allowed) return refuse(429, 'RATE_LIMITED');
        const { orderId, unitId, operation } = scope.data;
        const data = await accessDigitalDelivery({ orderId, unitId }, actor, operation, parsed.data.payload);
        return reply.send({ success: true, data });
      } catch (error) {
        // No provider errors, validation details or candidate bytes enter a public diagnostic.
        if (error instanceof ApiError) {
          if (error.code === 'UNAUTHORIZED') return refuse(401, error.code);
          if (error.code === 'FORBIDDEN') return refuse(403, error.code);
          if (error.code === 'NOT_FOUND') return refuse(404, error.code);
        }
        return refuse(503, 'DIGITAL_DELIVERY_UNAVAILABLE');
      }
    },
  );
}
