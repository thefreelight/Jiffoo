import type { FastifyInstance } from 'fastify';
import { fulfillmentObservationEvidence, shipmentAllocationCommand, shipmentDispatchCommand } from '@jiffoo/shared';
import { allocateOrderShipment, dispatchUnitFulfillment, observeUnitFulfillment, readUnitExecutionHistory, recoverUnitFulfillment, startUnitFulfillment, transitionOrderShipment } from '@/core/order/fulfillment';
import { readAdvancedOrder } from '@/core/order/advanced-read';
import { adminAdvancedOrderSchema, shipmentActionSchema, unitExecutionHistorySchema, unitExecutionSchema, unitObservationSchema } from '@/core/order/advanced-order-schemas';
import { sendSuccess } from '@/utils/response';
import { ApiError, sendMappedError } from '@/utils/api-errors';
import { createSuccessResponseSchema, createTypedReadResponses, errorResponseSchema } from '@/types/common-dto';

const id = { type: 'string', minLength: 1, maxLength: 255 } as const;
const params = { type: 'object', required: ['id'], properties: { id } } as const;
const keyHeader = { type: 'object', required: ['idempotency-key'], properties: { 'idempotency-key': id } } as const;
const tagged = { tags: ['admin-orders'], security: [{ bearerAuth: [] }] };
const extra = (key: string) => ({ type: 'object', required: ['id', key], properties: { id, [key]: id } });
const stateConflict = { ...errorResponseSchema, description: 'INVALID_ORDER_TRANSITION or ORDER_IDEMPOTENCY_CONFLICT.' };

function requestKey(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 255) throw new ApiError('VALIDATION_ERROR');
  return value.trim();
}

function shipmentResult({ id, status, carrier, trackingNumber, shippedAt, deliveredAt }: {
  id: string; status: string; carrier: string | null; trackingNumber: string | null; shippedAt: Date | null; deliveredAt: Date | null;
}) {
  return { id, status, carrier, trackingNumber, shippedAt: shippedAt?.toISOString() ?? null, deliveredAt: deliveredAt?.toISOString() ?? null };
}

export async function advancedAdminOrderRoutes(app: FastifyInstance) {
  app.get<{ Params: { id: string } }>('/:id/advanced', { schema: { ...tagged, params, summary: 'Read independent order dimensions and units',
    response: createTypedReadResponses(adminAdvancedOrderSchema) } },
    async (request, reply) => {
      try { return sendSuccess(reply.header('Cache-Control', 'private, no-store'), await readAdvancedOrder(request.params.id)); }
      catch (error) { return sendMappedError(reply, error); }
    });
  app.post<{ Params: { id: string } }>('/:id/shipments', { schema: { ...tagged, params, headers: keyHeader, summary: 'Allocate physical units to a shipment',
    body: { type: 'object', required: ['unitIds'], additionalProperties: false, properties: { unitIds: { type: 'array', minItems: 1, uniqueItems: true, items: id } } },
    response: { ...createTypedReadResponses(shipmentActionSchema), 409: stateConflict },
  } }, async (request, reply) => {
    try {
      const { unitIds } = shipmentAllocationCommand.parse(request.body);
      return sendSuccess(reply, shipmentResult(await allocateOrderShipment(request.params.id, unitIds, requestKey(request.headers['idempotency-key']))));
    } catch (error) { return sendMappedError(reply, error); }
  });
  for (const [action, status] of [['dispatch', 'SHIPPED'], ['deliver', 'DELIVERED'], ['cancel', 'CANCELLED']] as const) {
    app.post<{ Params: { id: string; shipmentId: string } }>(`/:id/shipments/:shipmentId/${action}`, { schema: {
      ...tagged, params: extra('shipmentId'), summary: `${action} one shipment`,
      response: { ...createTypedReadResponses(shipmentActionSchema), 409: stateConflict },
      ...(action === 'dispatch' ? { body: { type: 'object', required: ['carrier', 'trackingNumber'], additionalProperties: false, properties: { carrier: { ...id, maxLength: 128 }, trackingNumber: id } } } : {}),
    } }, async (request, reply) => {
      try {
        return sendSuccess(reply, shipmentResult(await transitionOrderShipment(request.params.id, request.params.shipmentId,
          status === 'SHIPPED' ? { status, ...shipmentDispatchCommand.parse(request.body) } : { status })));
      } catch (error) { return sendMappedError(reply, error); }
    });
  }
  app.post<{ Params: { id: string; unitId: string }; Body?: { provider?: string } | null }>('/:id/units/:unitId/executions', { schema: {
    ...tagged, params: extra('unitId'), headers: keyHeader, summary: 'Start or recover a nonphysical fulfillment execution',
    body: { type: 'object', nullable: true, additionalProperties: false, properties: { provider: id } },
    response: { ...createTypedReadResponses(unitExecutionSchema), 409: stateConflict },
  } }, async (request, reply) => {
    try {
      const key = requestKey(request.headers['idempotency-key']);
      if (request.body?.provider) return sendSuccess(reply, await dispatchUnitFulfillment(request.params.id, request.params.unitId, key, request.body.provider));
      const execution = await startUnitFulfillment(request.params.id, request.params.unitId, key);
      return sendSuccess(reply, { id: execution.id, status: execution.status, requestKey: execution.requestKey, sequence: execution.sequence });
    } catch (error) { return sendMappedError(reply, error); }
  });
  app.get<{ Params: { id: string; unitId: string } }>('/:id/units/:unitId/executions', { schema: {
    ...tagged, params: extra('unitId'), summary: 'Read the durable execution and observation history of one unit',
    response: createTypedReadResponses(unitExecutionHistorySchema),
  } }, async (request, reply) => {
    try { return sendSuccess(reply.header('Cache-Control', 'private, no-store'), await readUnitExecutionHistory(request.params.id, request.params.unitId)); }
    catch (error) { return sendMappedError(reply, error); }
  });
  app.post<{ Params: { id: string; executionId: string } }>('/:id/executions/:executionId/recover', { schema: {
    ...tagged, params: extra('executionId'), summary: 'Recover a provider execution by its original durable request',
    response: { ...createTypedReadResponses(unitExecutionSchema), 409: stateConflict },
  } }, async (request, reply) => {
    try { return sendSuccess(reply, await recoverUnitFulfillment(request.params.id, request.params.executionId)); }
    catch (error) { return sendMappedError(reply, error); }
  });
  app.post<{ Params: { id: string; executionId: string } }>('/:id/executions/:executionId/observations', { schema: {
    ...tagged, params: extra('executionId'), summary: 'Record authorized manual fulfillment evidence',
    response: { 200: createSuccessResponseSchema(unitObservationSchema) },
    body: { type: 'object', required: ['sourceEventKey', 'outcome', 'evidence'], additionalProperties: false, properties: {
      sourceEventKey: id, sourceRevision: { type: 'string', pattern: '^(0|[1-9][0-9]*)$' }, observedAt: { type: 'string', format: 'date-time' },
      outcome: { enum: ['SUBMITTED', 'UNKNOWN', 'SUCCEEDED', 'NOT_EXECUTED', 'FAILED_CONFIRMED'] }, evidence: { type: 'object' },
    } },
  } }, async (request, reply) => {
    try {
      const observation = await observeUnitFulfillment(request.params.id, request.params.executionId, fulfillmentObservationEvidence.parse(request.body));
      return sendSuccess(reply, { id: observation.id, disposition: observation.disposition, outcome: observation.outcome });
    } catch (error) { return sendMappedError(reply, error); }
  });
}
