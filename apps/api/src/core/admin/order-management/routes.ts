import { ApiError, sendMappedError } from '@/utils/api-errors';
/**
 * Admin Order Routes
 */

import { FastifyInstance } from 'fastify';
import { AdminOrderService } from './service';
import { sendSuccess, sendError } from '@/utils/response';
import { adminOrderSchemas } from './schemas';
import { createOrderExport } from './export';
import { createOrderPrintPayload } from './print';
import type { OrderExportSelection, OrderSort, OrderFilter } from './list-query';
import { getLocaleFromRequest } from '@/utils/i18n';

export async function adminOrderRoutes(fastify: FastifyInstance) {
  fastify.get('/:id/neighbors', {
    schema: { tags: ['admin-orders'], summary: 'Get adjacent orders in the current list', security: [{ bearerAuth: [] }], ...adminOrderSchemas.neighbors },
  }, async (request, reply) => {
    try { return sendSuccess(reply, await AdminOrderService.getOrderNeighbors((request.params as { id: string }).id, request.query as OrderFilter & OrderSort)); }
    catch (error) { return sendMappedError(reply, error); }
  });
  fastify.post('/print', {
    schema: { tags: ['admin-orders'], summary: 'Resolve selected orders into a printable payload', security: [{ bearerAuth: [] }], ...adminOrderSchemas.printOrders },
  }, async (request, reply) => {
    try {
      const body = (request.body || {}) as { selection?: OrderExportSelection; sort?: OrderSort; sortBy?: OrderSort['sortBy']; sortOrder?: OrderSort['sortOrder'] };
      if (!body.selection || (body.selection.mode !== 'ids' && body.selection.mode !== 'filter')) throw new ApiError('VALIDATION_ERROR');
      if (body.selection.mode === 'ids' && (!Array.isArray(body.selection.ids) || body.selection.ids.length === 0)) throw new ApiError('VALIDATION_ERROR');
      if (body.selection.mode === 'filter' && (!body.selection.filter || typeof body.selection.filter !== 'object')) throw new ApiError('VALIDATION_ERROR');
      const sort: OrderSort = { sortBy: body.sort?.sortBy ?? body.sortBy, sortOrder: body.sort?.sortOrder ?? body.sortOrder };
      const result = await createOrderPrintPayload(body.selection, sort);
      return sendSuccess(reply, result);
    } catch (error) { return sendMappedError(reply, error); }
  });
  fastify.post('/export', {
    schema: { tags: ['admin-orders'], summary: 'Export selected orders as CSV', security: [{ bearerAuth: [] }], ...adminOrderSchemas.exportOrders },
  }, async (request, reply) => {
    try {
      const body = request.body as OrderSort & { selection: OrderExportSelection };
      const result = await createOrderExport(body.selection, body, getLocaleFromRequest(undefined, request.headers['accept-language']));
      return reply.type('text/csv; charset=utf-8').header('Content-Disposition', `attachment; filename="${result.filename}"`).send(result.stream);
    } catch (error) { return sendMappedError(reply, error); }
  });
  for (const [path, outcome] of [
    ['confirm-review-payment', 'PAID'], ['close-review-payment', 'NOT_CHARGED'],
  ] as const) {
    fastify.post(`/:id/${path}`, {
      preValidation: async request => {
        const reference = (request.body as { reference?: string } | undefined)?.reference;
        if (typeof reference !== 'string' || !reference.trim()) throw new ApiError('PAYMENT_REFERENCE_REQUIRED');
      },
      schema: { tags: ['admin-orders'], summary: outcome === 'PAID' ? 'Confirm reviewed payment received' : 'Close reviewed payment as not charged',
        security: [{ bearerAuth: [] }], ...adminOrderSchemas.resolvePaymentReview },
    }, async (request, reply) => {
      try {
        const { id } = request.params as { id: string };
        const { paymentId, reference } = request.body as { paymentId: string; reference: string };
        return sendSuccess(reply, await AdminOrderService.resolvePaymentReview(id, paymentId, request.user!.id, outcome, reference));
      } catch (error) { return sendMappedError(reply, error); }
    });
  }
  // Apply auth middleware to all admin order routes (before schema validation)

  // Get orders list
  fastify.get('/', {
    schema: {
      tags: ['admin-orders'],
      summary: 'Get orders list',
      description: 'Get paginated list of all orders (admin only)',
      security: [{ bearerAuth: [] }],
      ...adminOrderSchemas.listOrders,
    }
  }, async (request, reply) => {
    try {
      const { page, limit, status, statuses, search, paymentStatus, paymentReview, sortBy, sortOrder, createdFrom, createdTo, customerId } = request.query as OrderFilter & OrderSort & { page?: number; limit?: number };
      const result = await AdminOrderService.getOrders(page, limit, status, search, paymentStatus, paymentReview, { sortBy, sortOrder, createdFrom, createdTo, customerId, statuses });
      return sendSuccess(reply, result);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Get global order stats
  fastify.get('/stats', {
    schema: {
      tags: ['admin-orders'],
      summary: 'Get order stats',
      description: 'Get global order statistics for admin orders page',
      security: [{ bearerAuth: [] }],
      ...adminOrderSchemas.getOrderStats,
    }
  }, async (_request, reply) => {
    try {
      const result = await AdminOrderService.getOrderStats();
      return sendSuccess(reply, result);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Get order by ID
  fastify.get('/:id', {
    schema: {
      tags: ['admin-orders'],
      summary: 'Get order by ID',
      description: 'Get detailed order information (admin only)',
      security: [{ bearerAuth: [] }],
      ...adminOrderSchemas.getOrder,
    }
  }, async (request, reply) => {
    try {
      const { id } = request.params as any;
      const order = await AdminOrderService.getOrderById(id);
      if (!order) {
        return sendError(reply, 404, 'NOT_FOUND', 'Order not found');
      }
      return sendSuccess(reply, order);
    } catch (error) { return sendMappedError(reply, error); }
  });

  fastify.post('/:id/record-manual-payment', {
    preValidation: async request => {
      const reference = (request.body as { reference?: string } | undefined)?.reference;
      if (typeof reference !== 'string' || !reference.trim()) throw new ApiError('PAYMENT_REFERENCE_REQUIRED');
    },
    schema: {
      tags: ['admin-orders'],
      summary: 'Record a manual payment',
      description: 'Mark a pending manual payment as paid (admin only)',
      security: [{ bearerAuth: [] }],
      ...adminOrderSchemas.recordManualPayment,
    },
  }, async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const { reference } = (request.body || {}) as { reference: string };
      const order = await AdminOrderService.recordManualPayment(id, request.user!.id, reference);
      return sendSuccess(reply, order);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Ship order
  fastify.post('/:id/ship', {
    schema: {
      tags: ['admin-orders'],
      summary: 'Ship order with tracking info',
      description: 'Mark order as shipped and add tracking information (admin only)',
      security: [{ bearerAuth: [] }],
      ...adminOrderSchemas.shipOrder,
    }
  }, async (request, reply) => {
    try {
      const { id } = request.params as any;
      const data = request.body as any;
      const result = await AdminOrderService.shipOrder(id, data);
      return sendSuccess(reply, result);
    } catch (error) { return sendMappedError(reply, error); }
  });

  fastify.post('/:id/deliver', {
    schema: {
      tags: ['admin-orders'],
      summary: 'Mark order delivered',
      security: [{ bearerAuth: [] }],
      ...adminOrderSchemas.deliverOrder,
    },
  }, async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      return sendSuccess(reply, await AdminOrderService.deliverOrder(id));
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Refund order
  fastify.post('/:id/refund', {
    preValidation: async request => {
      const reference = (request.body as { reference?: string } | undefined)?.reference;
      if (typeof reference !== 'string' || !reference.trim()) throw new ApiError('PAYMENT_REFERENCE_REQUIRED');
    },
    schema: {
      tags: ['admin-orders'],
      summary: 'Record an offline full refund',
      description: 'Record a completed offline full refund and its reference (admin only)',
      security: [{ bearerAuth: [] }],
      ...adminOrderSchemas.refundOrder,
    }
  }, async (request, reply) => {
    try {
      const { id } = request.params as any;
      const data = request.body as any;
      // Explicitly pick only allowed fields, ensuring amount is not passed even if present in raw body
      const refund = await AdminOrderService.refundOrder(id, {
        reason: data.reason,
        idempotencyKey: data.idempotencyKey,
        reference: data.reference,
        actorId: request.user!.id,
      });
      return sendSuccess(reply, refund);
    } catch (error) { return sendMappedError(reply, error); }
  });

  // Cancel order
  fastify.post('/:id/refund-required-payment', {
    preValidation: async request => {
      const reference = (request.body as { reference?: string } | undefined)?.reference;
      if (typeof reference !== 'string' || !reference.trim()) throw new ApiError('PAYMENT_REFERENCE_REQUIRED');
    },
    schema: {
      tags: ['admin-orders'], summary: 'Record an offline refund for a refund-required payment',
      security: [{ bearerAuth: [] }], ...adminOrderSchemas.resolveRefundRequiredPayment,
    },
  }, async (request, reply) => {
    try {
      const { id } = request.params as { id: string };
      const data = request.body as { paymentId: string; providerPaymentId: string; reference: string; idempotencyKey: string };
      return sendSuccess(reply, await AdminOrderService.resolveRefundRequiredPayment(id, { ...data, actorId: request.user!.id }));
    } catch (error) { return sendMappedError(reply, error); }
  });

  fastify.post('/:id/cancel', {
    schema: {
      tags: ['admin-orders'],
      summary: 'Cancel order',
      description: 'Cancel an order with reason (admin only)',
      security: [{ bearerAuth: [] }],
      ...adminOrderSchemas.cancelOrder,
    }
  }, async (request, reply) => {
    try {
      const { id } = request.params as any;
      const data = request.body as any;
      const order = await AdminOrderService.cancelOrder(id, data);
      return sendSuccess(reply, order);
    } catch (error) { return sendMappedError(reply, error); }
  });
}
