import { sendMappedError } from '@/utils/api-errors';
import { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authMiddleware, dualAuthMiddleware } from '@/core/auth/middleware';
import { CheckoutService } from './service';
import { sendSuccess } from '@/utils/response';
import { checkoutSchemas } from './schemas';
import { ApiError } from '@/utils/api-errors';
import { phase4Core } from '@/core/shared/phase4-boundaries';
import { z } from 'zod';
import { adminPurchaseQuoteInput, confirmPurchaseQuote, createPurchaseQuote, getPurchaseQuote, purchaseConfirmation, purchaseQuoteInput } from './purchase';

async function customerOrGuest(request: FastifyRequest, reply: FastifyReply) {
  if (!request.headers.authorization) return { guestPrincipalId: (await phase4Core().requireGuestSession(request)).id };
  await authMiddleware(request, reply);
  if (reply.sent) return null;
  if (request.user?.role !== 'USER') throw new ApiError('FORBIDDEN');
  return { userId: request.user.id };
}

const quotationRoute = (summary: string) => ({ tags: ['checkout'], summary });

export async function checkoutRoutes(fastify: FastifyInstance) {
  fastify.post('/quote', { schema: checkoutSchemas.quote }, async (request, reply) => {
    try {
      let owner: string | { guestPrincipalId: string };
      if (request.headers.authorization) {
        await dualAuthMiddleware('checkout:create')(request, reply);
        if (reply.sent) return;
        owner = request.user!.id;
      } else {
        owner = { guestPrincipalId: (await phase4Core().requireGuestSession(request)).id };
      }
      const body = request.body as { shippingAddress?: { country: string; state?: string; city?: string; postalCode?: string; addressLine1?: string; addressLine2?: string }; taxAddress?: { country: string; state?: string; city?: string; postalCode?: string; addressLine1?: string; addressLine2?: string }; shippingOptionId?: string };
      const stages = new Map<string, number>();
      const profile = request.headers['x-jiffoo-checkout-profile'] === '1';
      const observe = (stage: string, durationMs: number) => { stages.set(stage, (stages.get(stage) ?? 0) + durationMs); };
      const quote = await CheckoutService.quote(owner, body, profile ? observe : undefined);
      reply.header('Cache-Control', 'private, no-store');
      if (profile) reply.header('Server-Timing', [...stages].map(([stage, ms]) => `${stage};dur=${ms.toFixed(3)}`).join(', '));
      return sendSuccess(reply, quote);
    } catch (error) { return sendMappedError(reply, error); }
  });
  fastify.post('/quotes', { schema: quotationRoute('Create a binding purchase quotation') }, async (request, reply) => {
    try {
      const buyer = await customerOrGuest(request, reply);
      if (!buyer) return;
      return sendSuccess(reply.header('Cache-Control', 'private, no-store'), await createPurchaseQuote(buyer, purchaseQuoteInput.parse(request.body)), undefined, 201);
    } catch (error) { return sendMappedError(reply, error); }
  });
  fastify.get<{ Params: { id: string } }>('/quotes/:id', { schema: quotationRoute('Read a binding purchase quotation') }, async (request, reply) => {
    try {
      const buyer = await customerOrGuest(request, reply);
      if (!buyer) return;
      return sendSuccess(reply.header('Cache-Control', 'private, no-store'), await getPurchaseQuote(buyer, z.string().uuid().parse(request.params.id)));
    } catch (error) { return sendMappedError(reply, error); }
  });
  fastify.post('/confirm', { schema: quotationRoute('Confirm and consume a purchase quotation') }, async (request, reply) => {
    try {
      const buyer = await customerOrGuest(request, reply);
      if (!buyer) return;
      const result = await confirmPurchaseQuote(buyer, purchaseConfirmation.parse(request.body), request.headers['idempotency-key']);
      return sendSuccess(reply.header('Cache-Control', 'private, no-store'), result, undefined, result.replayed ? 200 : 201);
    } catch (error) { return sendMappedError(reply, error); }
  });
}

export async function adminCheckoutRoutes(fastify: FastifyInstance) {
  fastify.post('/quotes', { schema: quotationRoute('Create a classified quotation for a customer') }, async (request, reply) => {
    try {
      const { customerId, classification, ...input } = adminPurchaseQuoteInput.parse(request.body);
      return sendSuccess(reply.header('Cache-Control', 'private, no-store'),
        await createPurchaseQuote({ staffId: request.user!.id, userId: customerId }, input, classification), undefined, 201);
    } catch (error) { return sendMappedError(reply, error); }
  });
  fastify.post('/confirm', { schema: quotationRoute('Confirm a classified customer quotation') }, async (request, reply) => {
    try {
      const result = await confirmPurchaseQuote({ staffId: request.user!.id }, purchaseConfirmation.parse(request.body), request.headers['idempotency-key']);
      return sendSuccess(reply.header('Cache-Control', 'private, no-store'), result, undefined, result.replayed ? 200 : 201);
    } catch (error) { return sendMappedError(reply, error); }
  });
}
