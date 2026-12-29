import { FastifyInstance } from 'fastify';
import { ApiError } from '@/utils/api-errors';
import { NotificationStatus, type Prisma } from '@prisma/client';
import { prisma } from '@/config/database';
import { EmailVerificationService } from '@/core/auth/email-verification.service';
import { sendError, sendSuccess } from '@/utils/response';
import { createTypedCreateResponses, createTypedReadResponses, errorResponseSchema } from '@/types/common-dto';
import { AuditService } from '@/core/audit/service';
import { resendNotification } from '@/core/notifications/service';

const deliveryValues = ['UNKNOWN', 'DELIVERED', 'DELAYED', 'BOUNCED', 'COMPLAINED', 'FAILED'] as const;
const statusValues = ['PENDING', 'SENDING', 'SENT', 'FAILED'] as const;
const detailSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' }, type: { type: 'string' }, channel: { type: 'string' },
    recipientUserId: { type: ['string', 'null'] }, toAddress: { type: 'string' },
    locale: { type: 'string' }, subject: { type: 'string' }, html: { type: 'string' }, text: { type: 'string' },
    deliveryStatus: { type: 'string', enum: deliveryValues }, deliveryUpdatedAt: { type: ['string', 'null'], format: 'date-time' },
    receiptTimeline: { type: 'array', maxItems: 100, items: { type: 'object', properties: { id: { type: 'string' }, type: { type: 'string', enum: ['delivered', 'delayed', 'bounced', 'complained', 'failed'] }, occurredAt: { type: 'string', format: 'date-time' }, receivedAt: { type: 'string', format: 'date-time' } }, required: ['id','type','occurredAt','receivedAt'], additionalProperties: false } },
    status: { type: 'string', enum: statusValues }, attempts: { type: 'integer' },
    nextAttemptAt: { type: 'string', format: 'date-time' }, lastError: { type: ['string', 'null'] },
    providerSlug: { type: ['string', 'null'] }, providerMessageId: { type: ['string', 'null'] },
    relatedType: { type: ['string', 'null'] }, relatedId: { type: ['string', 'null'] },
    resentFromId: { type: ['string', 'null'] }, createdAt: { type: 'string', format: 'date-time' },
    updatedAt: { type: 'string', format: 'date-time' }, sentAt: { type: ['string', 'null'], format: 'date-time' },
  },
  required: ['id', 'type', 'channel', 'recipientUserId', 'toAddress', 'locale', 'subject', 'html', 'text', 'status', 'deliveryStatus', 'deliveryUpdatedAt', 'attempts', 'nextAttemptAt', 'lastError', 'providerSlug', 'providerMessageId', 'relatedType', 'relatedId', 'resentFromId', 'createdAt', 'updatedAt', 'sentAt'],
  additionalProperties: false,
} as const;

const listSchema = {
  type: 'object',
  properties: {
    items: { type: 'array', items: detailSchema },
    page: { type: 'integer' }, limit: { type: 'integer' },
    total: { type: 'integer' }, totalPages: { type: 'integer' },
    counts: { type: 'object', properties: Object.fromEntries(['all', ...statusValues].map(status => [status, { type: 'integer', minimum: 0 }])), required: ['all', ...statusValues], additionalProperties: false },
    types: { type: 'array', items: { type: 'string' } },
  },
  required: ['items', 'page', 'limit', 'total', 'totalPages'],
  additionalProperties: false,
} as const;

const publicFields = {
  id: true, type: true, channel: true, recipientUserId: true, toAddress: true,
  locale: true, subject: true, html: true, text: true, status: true, deliveryStatus: true, deliveryUpdatedAt: true, attempts: true,
  nextAttemptAt: true, lastError: true, providerSlug: true, providerMessageId: true,
  relatedType: true, relatedId: true, resentFromId: true, createdAt: true,
  updatedAt: true, sentAt: true,
} as const;

export async function adminNotificationRoutes(fastify: FastifyInstance) {
  fastify.get('/', {
    schema: {
      tags: ['admin-notifications'], security: [{ bearerAuth: [] }],
      querystring: {
        type: 'object',
        properties: {
          page: { type: 'integer', minimum: 1, default: 1 },
          limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
          status: { type: 'string', enum: statusValues },
          deliveryStatus: { type: 'string', enum: deliveryValues },
          search: { type: 'string', maxLength: 320 },
          type: { type: 'string', maxLength: 100 },
          sort: { type: 'string', enum: ['newest', 'oldest'], default: 'newest' },
        },
      },
      response: createTypedReadResponses(listSchema),
    },
  }, async (request, reply) => {
    const { page = 1, limit = 20, status, search, type, sort, deliveryStatus } = request.query as { page?: number; limit?: number; status?: NotificationStatus; deliveryStatus?: typeof deliveryValues[number]; search?: string; type?: string; sort?: string };
    const filters: Prisma.NotificationWhereInput = {
      ...(deliveryStatus ? { deliveryStatus } : {}),
      ...(search ? { toAddress: { contains: search, mode: 'insensitive' } } : {}),
      ...(type ? { type } : {}),
    };
    const where = { ...filters, ...(status ? { status } : {}) };
    const [items, total, grouped, types] = await Promise.all([
      prisma.notification.findMany({ where, select: publicFields, orderBy: [{ createdAt: sort === 'oldest' ? 'asc' : 'desc' }, { id: sort === 'oldest' ? 'asc' : 'desc' }], skip: (page - 1) * limit, take: limit }),
      prisma.notification.count({ where }),
      prisma.notification.groupBy({ by: ['status'], where: filters, _count: { _all: true } }),
      prisma.notification.findMany({ distinct: ['type'], select: { type: true }, orderBy: { type: 'asc' } }),
    ]);
    const counts = { all: 0, PENDING: 0, SENDING: 0, SENT: 0, FAILED: 0 };
    for (const group of grouped) { counts[group.status] = group._count._all; counts.all += group._count._all; }
    return sendSuccess(reply, { items, page, limit, total, totalPages: Math.ceil(total / limit), counts, types: types.map(item => item.type) });
  });

  fastify.get('/:id', {
    schema: {
      tags: ['admin-notifications'], security: [{ bearerAuth: [] }],
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      response: createTypedReadResponses(detailSchema),
    },
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const item = await prisma.notification.findUnique({ where: { id }, select: publicFields });
    const receiptTimeline = item ? await prisma.notificationReceipt.findMany({ where: { notificationId: id }, select: { id: true, type: true, occurredAt: true, receivedAt: true }, orderBy: [{ occurredAt: 'desc' }, { receivedAt: 'desc' }, { id: 'desc' }], take: 100 }) : [];
    return item ? sendSuccess(reply, { ...item, receiptTimeline }) : sendError(reply, 404, 'NOT_FOUND', 'Notification not found');
  });

  fastify.post('/:id/resend', {
    schema: {
      tags: ['admin-notifications'], security: [{ bearerAuth: [] }],
      params: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
      body: { type: 'object', required: ['idempotencyKey'], properties: { idempotencyKey: { type: 'string', minLength: 1, maxLength: 256 } }, additionalProperties: false },
      response: { ...createTypedCreateResponses(detailSchema), 404: errorResponseSchema },
    },
  }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const { idempotencyKey } = request.body as { idempotencyKey: string };
    const original = await prisma.notification.findUnique({ where: { id } });
    if (!original) return sendError(reply, 404, 'NOT_FOUND', 'Notification not found');
    if (original.type === 'password_reset' || original.type === 'guest_order_recovery') {
      return sendError(reply, 409, 'NOT_RESENDABLE', 'Recovery notifications cannot be resent');
    }
    const dedupKey = `notification:resend:${id}:${idempotencyKey}`;
    const resentId = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM public.notifications WHERE id = ${id} FOR UPDATE`;
      const existing = await tx.notification.findUnique({ where: { dedupKey } });
      if (existing) return existing.id;
      let createdId: string;
      if (original.type === 'email_verification' || original.type === 'staff_invite') {
        if (!original.recipientUserId) throw new ApiError('RECIPIENT_MISSING');
        const user = await tx.user.findUnique({ where: { id: original.recipientUserId } });
        if (!user) throw new ApiError('RECIPIENT_MISSING');
        createdId = await resendNotification(tx, original, {
          dedupKey,
          createCopy: async copyTx => {
            if (original.type === 'staff_invite') await EmailVerificationService.createStaffInvitation(copyTx, user.id, user.email, user.username, original.id);
            else await EmailVerificationService.createVerification(copyTx, user.id, user.email, user.username, original.id);
          },
        });
      } else {
        createdId = await resendNotification(tx, original, { dedupKey });
      }
      await AuditService.write(tx, {
        actorId: request.user!.id, action: 'NOTIFICATION_RESENT', targetType: 'notification', targetId: original.id,
        summary: { resentId: createdId, idempotencyKey },
      });
      return createdId;
    });
    const resent = await prisma.notification.findUniqueOrThrow({ where: { id: resentId }, select: publicFields });
    return sendSuccess(reply, resent, 'Notification queued', 201);
  });
}
