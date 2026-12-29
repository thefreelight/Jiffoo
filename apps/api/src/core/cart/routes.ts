import { sendMappedError } from '@/utils/api-errors';
/**
 * Cart Routes
 */

import { FastifyInstance } from 'fastify';
import { CartService, type CartOwner } from './service';
import { authMiddleware, dualAuthMiddleware } from '@/core/auth/middleware';
import { phase4Core } from '@/core/shared/phase4-boundaries';
import { sendSuccess, sendError } from '@/utils/response';
import { cartSchemas } from './schemas';
import { ApiError } from '@/utils/api-errors';

async function cartOwner(request: import('fastify').FastifyRequest): Promise<CartOwner> {
  if (request.user && request.headers.authorization) return request.user.id;
  return { guestPrincipalId: (await phase4Core().requireGuestSession(request)).id };
}

export async function cartRoutes(fastify: FastifyInstance) {
  // Apply dual auth (JWT or API token with cart:write scope)
  fastify.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (request.routeOptions.url.endsWith('/merge')) return;
    try {
      if (!request.headers.authorization && phase4Core().guestSessionDigest(request)) return;
      await dualAuthMiddleware('cart:write')(request, reply);
    } catch (error) { return sendMappedError(reply, error); }
  });

  fastify.post<{ Body: { guestRevision: string; customerRevision: string } }>('/merge', {
    onRequest: [authMiddleware],
    schema: {
      tags: ['cart'], security: [{ bearerAuth: [] }], body: {
        type: 'object', additionalProperties: false, required: ['guestRevision', 'customerRevision'],
        properties: {
          guestRevision: { type: 'string', pattern: '^(0|[1-9][0-9]{0,18})$' },
          customerRevision: { type: 'string', pattern: '^(0|[1-9][0-9]{0,18})$' },
        },
      }, response: cartSchemas.getCart.response,
    },
  }, async (request, reply) => {
    try {
      if (request.user!.role !== 'USER') throw new ApiError('FORBIDDEN');
      const guest = await phase4Core().resolveGuestMerge(request, request.user!.id);
      const cart = await CartService.mergeGuestCart(request.user!.id, guest, request.body.guestRevision, request.body.customerRevision);
      if (request.headers.cookie) {
        const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
        reply.header('Set-Cookie', `${phase4Core().guestSessionCookie}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
      }
      return sendSuccess(reply.header('Cache-Control', 'private, no-store'), cart);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Get cart
  fastify.get('/', {
    schema: {
      tags: ['cart'],
      summary: 'Get user cart',
      description: 'Retrieve current user shopping cart with all items',
      security: [{ bearerAuth: [] }],
      ...cartSchemas.getCart,
    }
  }, async (request, reply) => {
    try {
      const cart = await CartService.getCart(await cartOwner(request));
      return sendSuccess(reply, cart);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Add to cart
  fastify.post('/items', {
    schema: {
      tags: ['cart'],
      summary: 'Add item to cart',
      description: 'Add a product variant to the user cart',
      security: [{ bearerAuth: [] }],
      ...cartSchemas.addToCart,
    }
  }, async (request, reply) => {
    try {
      const { productId, quantity, variantId } = request.body as { productId: string; quantity?: number; variantId?: string };
      const cart = await CartService.addToCart(
        await cartOwner(request),
        productId,
        quantity,
        variantId
      );
      return sendSuccess(reply, cart);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Batch add to cart
  fastify.post('/items/batch', {
    schema: {
      tags: ['cart'],
      summary: 'Batch add items to cart',
      description: 'Add multiple products (with optional variants) to the user cart in a single request',
      security: [{ bearerAuth: [] }],
      ...cartSchemas.batchAddToCart,
    }
  }, async (request, reply) => {
    try {
      const { items } = request.body as any;
      const cart = await CartService.batchAddToCart(await cartOwner(request), items);
      return sendSuccess(reply, cart);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Update cart item
  fastify.put('/items/:itemId', {
    schema: {
      tags: ['cart'],
      summary: 'Update cart item quantity',
      description: 'Update the quantity of a specific cart item',
      security: [{ bearerAuth: [] }],
      ...cartSchemas.updateCartItem,
    }
  }, async (request, reply) => {
    try {
      const { itemId } = request.params as any;
      const { quantity } = request.body as any;
      const cart = await CartService.updateCartItem(
        await cartOwner(request),
        itemId,
        quantity
      );
      return sendSuccess(reply, cart);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Remove from cart
  fastify.delete('/items/:itemId', {
    schema: {
      tags: ['cart'],
      summary: 'Remove item from cart',
      description: 'Remove a specific item from the user cart',
      security: [{ bearerAuth: [] }],
      ...cartSchemas.removeFromCart,
    }
  }, async (request, reply) => {
    try {
      const { itemId } = request.params as any;
      const cart = await CartService.removeFromCart(await cartOwner(request), itemId);
      return sendSuccess(reply, cart);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Clear cart
  fastify.delete('/', {
    schema: {
      tags: ['cart'],
      summary: 'Clear cart',
      description: 'Remove all items from the user cart',
      security: [{ bearerAuth: [] }],
      ...cartSchemas.clearCart,
    }
  }, async (request, reply) => {
    try {
      const cart = await CartService.clearCart(await cartOwner(request));
      return sendSuccess(reply, cart);
    } catch (error) { return sendMappedError(reply, error); }
  });

}
