import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { prisma } from '@/config/database';
import { authMiddleware } from '@/core/auth/middleware';
import { lockOrder } from '@/core/shared/locks';
import { OrderService } from '@/core/order/service';
import { customerAdvancedOrder, readAdvancedOrderSnapshot } from '@/core/order/advanced-read';
import { customerAdvancedOrderSchema } from '@/core/order/advanced-order-schemas';
import { createTypedReadResponses } from '@/types/common-dto';
import { SharedProtectionUnavailable, sendProtectionUnavailable, sharedProtection } from '@/infra/shared-protection';
import { ApiError, sendMappedError } from '@/utils/api-errors';
import { sendSuccess } from '@/utils/response';
import {
  assertGuestOrigin, claimGuestOrder, createGuestSession, exchangeRecoveryToken,
  guestAccessCookie, guestOrderAccessDigest, guestSessionCookie, requestOrderRecovery, requireGuestOrderAccess,
} from './service';

const minute = 60_000;
const modeSchema = { type: 'string', enum: ['browser', 'native'] } as const;
const tokenSchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' };
const orderParams = { type: 'object', required: ['id'], properties: { id: { type: 'string', minLength: 1, maxLength: 128 } } };
const orderSchema = { type: 'object', properties: { orderId: { type: 'string' } }, required: ['orderId'] };
const accessSchema = { type: 'object', properties: {
  expiresAt: { type: 'string', format: 'date-time' }, token: tokenSchema,
}, required: ['expiresAt'] };
const success = (data: object) => ({ type: 'object', properties: { success: { const: true }, data }, required: ['success', 'data'] });

function privateReply(reply: FastifyReply) { return reply.header('Cache-Control', 'private, no-store'); }
function respondCredential(reply: FastifyReply, mode: string, name: string, value: { token: string; expiresAt: Date; orderId?: string }, status = 200) {
  privateReply(reply);
  const { token, expiresAt, ...publicFields } = value;
  if (mode === 'native') return sendSuccess(reply, { ...publicFields, expiresAt: expiresAt.toISOString(), token }, undefined, status);
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  reply.header('Set-Cookie', `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Expires=${expiresAt.toUTCString()}${secure}`);
  return sendSuccess(reply, { ...publicFields, expiresAt: expiresAt.toISOString() }, undefined, status);
}

function assertMode(request: FastifyRequest, mode: string) {
  if (mode === 'browser') assertGuestOrigin(request);
  else if (request.headers.origin || request.headers['sec-fetch-site']) throw new ApiError('FORBIDDEN');
}

async function rate(bucket: string, request: FastifyRequest, max: number) {
  if (!(await sharedProtection.rate(`guest-commerce:${bucket}:ip:${request.ip}`, minute, max)).allowed) throw new ApiError('RATE_LIMITED');
}

function errorReply(reply: FastifyReply, error: unknown) {
  if (error instanceof SharedProtectionUnavailable) return sendProtectionUnavailable(reply);
  return sendMappedError(reply, error);
}

export async function guestRoutes(app: FastifyInstance) {
  app.post<{ Body: { mode?: 'browser' | 'native' } }>('/checkout/guest/sessions', {
    schema: { tags: ['checkout'], body: { type: 'object', additionalProperties: false, properties: { mode: modeSchema } },
      response: { 201: success(accessSchema) } },
  }, async (request, reply) => {
    try {
      const mode = request.body?.mode ?? 'browser';
      assertMode(request, mode); await rate('session', request, 25);
      return respondCredential(reply, mode, guestSessionCookie, await createGuestSession(), 201);
    } catch (error) { return errorReply(privateReply(reply), error); }
  });

  app.post<{ Body: { orderNumber: string; email: string; purpose?: 'RECOVER' | 'CLAIM' } }>('/checkout/guest/recovery-requests', {
    schema: { tags: ['checkout'], body: {
      type: 'object', additionalProperties: false, required: ['orderNumber', 'email'],
      properties: { orderNumber: { type: 'string', minLength: 1, maxLength: 80 }, email: { type: 'string', format: 'email', maxLength: 254 },
        purpose: { type: 'string', enum: ['RECOVER', 'CLAIM'] } },
    }, response: { 202: success({ type: 'object', properties: { accepted: { const: true } }, required: ['accepted'] }) } },
  }, async (request, reply) => {
    try {
      if (request.headers.origin) assertGuestOrigin(request);
      await rate('recover', request, 8);
      const orderNumber = request.body.orderNumber.trim();
      const orderPermit = await sharedProtection.rate(`guest-commerce:recover:order:${orderNumber}`, 15 * minute, 3);
      if (orderPermit.allowed) await requestOrderRecovery({ orderNumber, email: request.body.email.trim(), purpose: request.body.purpose ?? 'RECOVER' });
      return sendSuccess(privateReply(reply), { accepted: true }, undefined, 202);
    } catch (error) { return errorReply(privateReply(reply), error); }
  });

  app.post<{ Body: { token: string; mode?: 'browser' | 'native' } }>('/checkout/guest/recovery-exchanges', {
    schema: { tags: ['checkout'], body: { type: 'object', additionalProperties: false, required: ['token'], properties: { token: tokenSchema, mode: modeSchema } },
      response: { 200: success({ type: 'object', properties: { ...orderSchema.properties, ...accessSchema.properties },
        required: [...orderSchema.required, ...accessSchema.required] }) } },
  }, async (request, reply) => {
    try {
      const mode = request.body.mode ?? 'browser';
      assertMode(request, mode); await rate('exchange', request, 10);
      return respondCredential(reply, mode, guestAccessCookie, await exchangeRecoveryToken(request.body.token));
    } catch (error) { return errorReply(privateReply(reply), error); }
  });

  app.get<{ Params: { id: string } }>('/orders/:id/guest', {
    schema: { tags: ['orders'], params: orderParams },
  }, async (request, reply) => {
    try {
      const proof = guestOrderAccessDigest(request);
      if (!proof) throw new ApiError('UNAUTHORIZED');
      const id = request.params.id;
      const order = await prisma.$transaction(async tx => {
        await lockOrder(tx, id);
        await requireGuestOrderAccess(tx, id, proof);
        return OrderService.getOrderById(id, undefined, tx);
      });
      if (!order) throw new ApiError('NOT_FOUND');
      return sendSuccess(privateReply(reply), order);
    } catch (error) { return errorReply(privateReply(reply), error); }
  });

  app.get<{ Params: { id: string } }>('/orders/:id/guest/advanced', {
    schema: { tags: ['orders'], params: orderParams, summary: 'Read an advanced order with guest checkout or recovery access',
      response: createTypedReadResponses(customerAdvancedOrderSchema),
      security: [{ guestSessionCookie: [] }, { guestSessionHeader: [] }, { guestOrderCookie: [] }, { guestOrderHeader: [] }] },
  }, async (request, reply) => {
    try {
      const proof = guestOrderAccessDigest(request);
      if (!proof) throw new ApiError('UNAUTHORIZED');
      const { id } = request.params;
      const result = await prisma.$transaction(async tx => {
        await requireGuestOrderAccess(tx, id, proof);
        return customerAdvancedOrder(await readAdvancedOrderSnapshot(tx, id));
      }, { isolationLevel: 'RepeatableRead' });
      return sendSuccess(privateReply(reply), result);
    } catch (error) { return errorReply(privateReply(reply), error); }
  });

  app.post<{ Params: { id: string }; Body: { token: string } }>('/orders/:id/claim', {
    onRequest: [authMiddleware],
    schema: {
      tags: ['orders'], security: [{ bearerAuth: [] }], params: orderParams,
      body: { type: 'object', additionalProperties: false, required: ['token'], properties: { token: tokenSchema } },
      response: { 200: success({ type: 'object', properties: { ...orderSchema.properties, claimed: { const: true } }, required: ['orderId', 'claimed'] }) },
    },
  }, async (request, reply) => {
    try {
      if (request.headers.origin) assertGuestOrigin(request);
      await rate('claim', request, 10);
      return sendSuccess(privateReply(reply), await claimGuestOrder(request.params.id, request.user!.id, request.body.token));
    } catch (error) { return errorReply(privateReply(reply), error); }
  });
}
