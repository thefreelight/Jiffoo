import { Prisma, type FulfillmentUnit } from '@prisma/client';
import { PLUGIN_CONTRACT_VERSIONS, type FulfillmentObservationEvidence, type FulfillmentV1Output } from '@jiffoo/shared';
import { prisma } from '@/config/database';
import { lockOrder } from '@/core/shared/locks';
import { confirmationDigest } from '@/core/shared/confirmation-digest';
import { ApiError } from '@/utils/api-errors';
import { CacheService } from '@/core/cache/service';
import { findDefaultInstallationSlug, getDefaultInstance } from '@/core/extensions/registry';
import { callContract } from '@/core/extensions/runtime/plugin-runtime';
import { emitEvent } from '@/infra/events/emit';
import { recordOrderStatusHistory } from './status-history';

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Executor = { installationId: string; generation: bigint; ownsDispatch?: boolean };
const dispatchRecoveryGraceMs = 120_000;

/** Called with the order row locked. Only the effective digital execution owns delivery. */
export async function readDigitalDeliveryExecution(tx: Pick<Tx, 'fulfillmentUnit'>, orderId: string, unitId: string) {
  const unit = await tx.fulfillmentUnit.findFirst({
    where: { id: unitId, orderId, kind: 'DIGITAL', status: 'DELIVERED' },
    select: { revision: true, executions: { orderBy: { sequence: 'desc' }, take: 1,
      select: { id: true, status: true, installationId: true, providerScope: true } } },
  });
  const execution = unit?.executions[0];
  if (!unit || execution?.status !== 'SUCCEEDED' || !execution.installationId ||
    ![`extension:${execution.installationId}`, `host:${execution.installationId}`].includes(execution.providerScope)) {
    throw new ApiError('NOT_FOUND');
  }
  return { id: execution.id, installationId: execution.installationId, unitRevision: unit.revision };
}

export function invalidateFulfillmentOrder(orderId: string) {
  return CacheService.incrementOrderVersion({ scope: 'order.fulfillment', reference: orderId });
}

async function funded(tx: Tx, orderId: string) {
  await lockOrder(tx, orderId);
  const order = await tx.order.findUnique({ where: { id: orderId }, select: {
    advancedOrderVersion: true, status: true, paymentStatus: true, shippingAddress: { select: { id: true } },
  } });
  if (!order || order.advancedOrderVersion !== 1) throw new ApiError('NOT_FOUND');
  if (order.status === 'CANCELLED' || !['PAID', 'REFUNDED', 'NOT_REQUIRED'].includes(order.paymentStatus)) throw new ApiError('INVALID_ORDER_TRANSITION');
  return order;
}

async function advance(tx: Tx, unit: FulfillmentUnit, status: FulfillmentUnit['status']) {
  if (unit.status === status) return;
  await tx.fulfillmentUnit.update({ where: { id: unit.id }, data: { status, revision: { increment: 1 } } });
  const outstanding = await tx.fulfillmentUnit.count({ where: { orderItemId: unit.orderItemId, status: { not: 'DELIVERED' } } });
  if (outstanding === 0) await tx.orderItem.update({ where: { id: unit.orderItemId }, data: { fulfillmentStatus: 'delivered' } });
  const order = await tx.order.findUniqueOrThrow({ where: { id: unit.orderId }, select: { status: true, paymentStatus: true } });
  if (order.status !== 'PROCESSING' && order.status !== 'SHIPPED') return;
  const stillOpen = await tx.fulfillmentUnit.count({ where: { orderId: unit.orderId, status: { not: 'DELIVERED' } } });
  const shipping = await tx.shipment.count({ where: { orderId: unit.orderId, status: 'SHIPPED' } });
  const notYetDispatched = shipping > 0 && await tx.fulfillmentUnit.count({ where: { orderId: unit.orderId, status: { not: 'DELIVERED' },
    OR: [{ kind: { not: 'PHYSICAL' } }, { shipments: { none: { releasedAt: null, shipment: { status: { in: ['SHIPPED', 'DELIVERED'] } } } } }],
  } });
  const next = stillOpen === 0 ? 'DELIVERED' : shipping > 0 && notYetDispatched === 0 ? 'SHIPPED' : order.status;
  if (next === order.status) return;
  const updated = await tx.order.update({ where: { id: unit.orderId }, data: { status: next }, include: { items: true } });
  if (next === 'SHIPPED') {
    const packageFact = await tx.shipment.findFirstOrThrow({ where: { orderId: unit.orderId, status: 'SHIPPED' },
      orderBy: [{ shippedAt: 'desc' }, { id: 'desc' }], include: { items: true } });
    await emitEvent(tx, 'order.fulfilled', updated.userId ? 1 : 2, updated.id, {
      id: updated.id, orderNumber: updated.orderNumber, userId: updated.userId, status: 'SHIPPED',
      subtotalAmount: Number(updated.subtotalAmount), shippingAmount: Number(updated.shippingAmount),
      taxAmount: Number(updated.taxAmount), totalAmount: Number(updated.totalAmount), currency: updated.currency,
      items: updated.items.map(item => ({ id: item.id, productId: item.productId, variantId: item.variantId,
        quantity: item.quantity, unitPrice: Number(item.unitPrice), fulfillmentData: null })),
      shipment: { id: packageFact.id, carrier: packageFact.carrier, trackingNumber: packageFact.trackingNumber,
        shippedAt: packageFact.shippedAt?.toISOString() ?? null,
        items: packageFact.items.map(({ orderItemId, quantity }) => ({ orderItemId, quantity })) },
    });
  }
  await recordOrderStatusHistory(tx, { orderId: unit.orderId, fromStatus: order.status, toStatus: next,
    fromPaymentStatus: order.paymentStatus, toPaymentStatus: order.paymentStatus, reason: 'unit_fulfillment_projection', actorType: 'system' });
}

export async function startUnitFulfillment(orderId: string, unitId: string, requestKey: string, executor?: Executor, transaction?: Tx) {
  const start = async (tx: Tx) => {
    await funded(tx, orderId);
    const unit = await tx.fulfillmentUnit.findFirst({ where: { id: unitId, orderId } });
    if (!unit || unit.kind === 'PHYSICAL') throw new ApiError('NOT_FOUND');
    const scope = executor ? `${executor.ownsDispatch ? 'extension' : 'host'}:${executor.installationId}` : 'manual';
    const key = confirmationDigest({ scope, orderId, unitId, requestKey });
    const prior = await tx.fulfillmentExecution.findUnique({ where: { requestKey: key } });
    if (prior) {
      if (prior.installationGeneration !== (executor?.generation ?? null)) throw new ApiError('FORBIDDEN');
      return prior;
    }
    if (!['READY', 'FAILED'].includes(unit.status)) throw new ApiError('INVALID_ORDER_TRANSITION');
    const last = await tx.fulfillmentExecution.findFirst({ where: { fulfillmentUnitId: unitId }, orderBy: { sequence: 'desc' } });
    if (last && !['NOT_EXECUTED', 'FAILED_CONFIRMED'].includes(last.status)) throw new ApiError('INVALID_ORDER_TRANSITION');
    const execution = await tx.fulfillmentExecution.create({ data: {
      fulfillmentUnitId: unitId, sequence: (last?.sequence ?? 0) + 1, requestKey: key,
      inputDigest: Buffer.from(confirmationDigest({ orderId, unitId, scope }), 'hex'), providerScope: scope,
      installationId: executor?.installationId, installationGeneration: executor?.generation,
    } });
    await advance(tx, unit, 'IN_PROGRESS');
    return execution;
  };
  if (transaction) return start(transaction);
  const execution = await prisma.$transaction(start);
  await invalidateFulfillmentOrder(orderId);
  return execution;
}

export async function observeUnitFulfillment(orderId: string, executionId: string, input: FulfillmentObservationEvidence, executor?: Executor, transaction?: Tx) {
  const observe = async (tx: Tx) => {
    await funded(tx, orderId);
    const execution = await tx.fulfillmentExecution.findFirst({ where: { id: executionId, unit: { orderId } }, include: { unit: true } });
    if (!execution || execution.shipmentItemId || execution.installationId !== (executor?.installationId ?? null)
      || execution.installationGeneration !== (executor?.generation ?? null)) throw new ApiError('NOT_FOUND');
    const evidenceDigest = Buffer.from(confirmationDigest(input), 'hex');
    const previous = await tx.fulfillmentObservation.findMany({ where: { executionId, sourceScope: execution.providerScope } });
    const sameKey = previous.filter(row => row.sourceEventKey === input.sourceEventKey);
    const replay = sameKey.find(row => Buffer.from(row.evidenceDigest).equals(evidenceDigest));
    if (replay) return replay;
    const revision = input.sourceRevision === undefined ? null : BigInt(input.sourceRevision);
    if (revision !== null && revision > 9223372036854775807n) throw new ApiError('VALIDATION_ERROR');
    const current = previous.filter(row => row.disposition === 'APPLIED');
    const terminal = ['SUCCEEDED', 'FAILED_CONFIRMED', 'NOT_EXECUTED'].includes(execution.status);
    const disposition = sameKey.length || (revision !== null && current.some(row => row.sourceRevision === revision))
      ? 'CONFLICT' : terminal || (revision !== null && current.some(row => row.sourceRevision !== null && row.sourceRevision > revision))
        ? 'STALE' : 'APPLIED';
    const observation = await tx.fulfillmentObservation.create({ data: {
      executionId, sourceScope: execution.providerScope, sourceEventKey: input.sourceEventKey, sourceRevision: revision,
      observedAt: input.observedAt ? new Date(input.observedAt) : null, evidenceDigest,
      disposition, evidence: JSON.parse(JSON.stringify(input.evidence)) as Prisma.InputJsonObject,
      outcome: disposition === 'APPLIED' ? input.outcome : null,
    } });
    if (disposition === 'APPLIED') {
      const closed = ['SUCCEEDED', 'FAILED_CONFIRMED', 'NOT_EXECUTED'].includes(input.outcome);
      await tx.fulfillmentExecution.update({ where: { id: executionId }, data: { status: input.outcome, finalizedAt: closed ? new Date() : null } });
      await advance(tx, execution.unit, input.outcome === 'SUCCEEDED' ? 'DELIVERED' : input.outcome === 'UNKNOWN' ? 'UNKNOWN' : closed ? 'FAILED' : 'IN_PROGRESS');
    }
    return observation;
  };
  if (transaction) return observe(transaction);
  const observation = await prisma.$transaction(observe);
  if (observation.disposition === 'APPLIED') await invalidateFulfillmentOrder(orderId);
  return observation;
}

/** The provider call follows the committed dispatch claim; a replay queries the original reference. */
export async function dispatchUnitFulfillment(orderId: string, unitId: string, requestKey: string, slug: string) {
  const provider = await getDefaultInstance(slug);
  if (!provider?.enabled || provider.deletedAt || provider.taskDependencyUnavailable) throw new ApiError('PLUGIN_DISABLED');
  const executor = { installationId: provider.id, generation: provider.protectionGeneration, ownsDispatch: true };
  const execution = await startUnitFulfillment(orderId, unitId, requestKey, executor);
  return resolveProviderExecution(orderId, unitId, execution, slug, executor);
}

export async function recoverUnitFulfillment(orderId: string, executionId: string) {
  const execution = await prisma.fulfillmentExecution.findFirst({ where: { id: executionId, unit: { orderId } } });
  if (!execution?.installationId || execution.installationGeneration === null) throw new ApiError('NOT_FOUND');
  if (['SUCCEEDED', 'NOT_EXECUTED', 'FAILED_CONFIRMED'].includes(execution.status)) return { id: execution.id, status: execution.status };
  const slug = await findDefaultInstallationSlug(execution.installationId);
  if (!slug) throw new ApiError('PLUGIN_DISABLED');
  return resolveProviderExecution(orderId, execution.fulfillmentUnitId, execution, slug,
    { installationId: execution.installationId, generation: execution.installationGeneration, ownsDispatch: execution.providerScope.startsWith('extension:') });
}

async function resolveProviderExecution(orderId: string, unitId: string, execution: { id: string; requestKey: string; status: string }, slug: string, executor: Executor) {
  if (['SUCCEEDED', 'NOT_EXECUTED', 'FAILED_CONFIRMED'].includes(execution.status)) return { id: execution.id, status: execution.status };
  const dispatch = await prisma.$transaction(async tx => {
    await funded(tx, orderId);
    const current = await getDefaultInstance(slug, tx);
    if (!current?.enabled || current.id !== executor.installationId || current.protectionGeneration !== executor.generation
      || current.deletedAt || current.taskDependencyUnavailable) throw new ApiError('PLUGIN_DISABLED');
    const stored = await tx.fulfillmentExecution.findUniqueOrThrow({ where: { id: execution.id } });
    if (['SUCCEEDED', 'NOT_EXECUTED', 'FAILED_CONFIRMED'].includes(stored.status)) return null;
    const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
    // The provider call runs outside the transaction. Do not act on an
    // absence query while the original dispatch can still be starting.
    if ((stored.status === 'UNKNOWN' || (stored.status === 'PREPARED' && !executor.ownsDispatch)) && now.getTime() - stored.updatedAt.getTime() < dispatchRecoveryGraceMs) return null;
    const claim = executor.ownsDispatch && await tx.fulfillmentExecution.updateMany({ where: { id: execution.id, status: 'PREPARED' }, data: { status: 'UNKNOWN', updatedAt: now } });
    const unit = await tx.fulfillmentUnit.findUniqueOrThrow({ where: { id: unitId } });
    if (claim && claim.count) await advance(tx, unit, 'UNKNOWN');
    return { unit, submit: !!claim && claim.count === 1 };
  });
  if (!dispatch) return prisma.fulfillmentExecution.findUniqueOrThrow({ where: { id: execution.id }, select: { id: true, status: true } });
  if (dispatch.submit) await invalidateFulfillmentOrder(orderId);
  const label = { kind: 'fulfillment-unit', id: execution.id, expectedProvider: executor };
  try {
    const observation = dispatch.submit
      ? await callContract(slug, 'fulfillment', PLUGIN_CONTRACT_VERSIONS.fulfillment, 'fulfillUnit', {
          requestKey: execution.requestKey, orderId, unitId, orderItemId: dispatch.unit.orderItemId, kind: dispatch.unit.kind, ordinal: dispatch.unit.ordinal,
        }, label) as FulfillmentV1Output<'fulfillUnit'>
      : await callContract(slug, 'fulfillment', PLUGIN_CONTRACT_VERSIONS.fulfillment, 'queryUnitExecution', { requestKey: execution.requestKey }, label) as FulfillmentV1Output<'queryUnitExecution'>;
    await observeUnitFulfillment(orderId, execution.id, observation, executor);
  } catch (error) {
    if (!(error instanceof ApiError) || !['PLUGIN_TIMEOUT', 'CONTRACT_CALL_FAILED', 'PLUGIN_CIRCUIT_OPEN'].includes(error.code)) throw error;
    // Keep the dispatch claim and provider request reference available for recovery.
  }
  const result = await prisma.fulfillmentExecution.findUniqueOrThrow({ where: { id: execution.id }, select: { id: true, status: true } });
  return result;
}

export async function readUnitExecutionHistory(orderId: string, unitId: string) {
  return prisma.$transaction(async tx => {
    const unit = await tx.fulfillmentUnit.findFirst({ where: { id: unitId, orderId }, select: { id: true } });
    if (!unit) throw new ApiError('NOT_FOUND');
    const executions = await tx.fulfillmentExecution.findMany({ where: { fulfillmentUnitId: unitId }, orderBy: { sequence: 'desc' },
      select: { id: true, status: true, sequence: true, installationId: true, shipmentItemId: true, createdAt: true, finalizedAt: true,
        observations: { orderBy: [{ receivedAt: 'desc' }, { id: 'asc' }], select: {
          id: true, disposition: true, outcome: true, receivedAt: true, observedAt: true, sourceRevision: true,
        } },
      } });
    return { unitId, executions: executions.map(({ installationId, shipmentItemId, observations, ...execution }) => ({ ...execution,
      owner: installationId ? 'PROVIDER' : shipmentItemId ? 'SHIPMENT' : 'MANUAL',
      observations: observations.map(({ sourceRevision, ...observation }) => ({ ...observation, sourceRevision: sourceRevision?.toString() ?? null })),
    })) };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function allocateOrderShipment(orderId: string, unitIds: string[], requestKey: string) {
  const idempotencyDigest = Buffer.from(confirmationDigest([...unitIds].sort()), 'hex');
  const shipment = await prisma.$transaction(async tx => {
    const order = await funded(tx, orderId);
    if (!order.shippingAddress) throw new ApiError('VALIDATION_ERROR');
    const replay = await tx.shipment.findUnique({ where: { orderId_requestKey: { orderId, requestKey } } });
    if (replay) {
      if (!replay.requestDigest || !Buffer.from(replay.requestDigest).equals(idempotencyDigest)) throw new ApiError('ORDER_IDEMPOTENCY_CONFLICT');
      return replay;
    }
    const units = await tx.fulfillmentUnit.findMany({ where: { orderId, id: { in: unitIds }, status: 'READY', kind: 'PHYSICAL',
      shipments: { none: { releasedAt: null } } }, orderBy: { id: 'asc' } });
    if (!units.length || units.length !== unitIds.length) throw new ApiError('INVALID_ORDER_TRANSITION');
    const shipment = await tx.shipment.create({ data: { orderId, requestKey, requestDigest: idempotencyDigest } });
    await tx.shipmentItem.createMany({ data: units.map(unit => ({
      shipmentId: shipment.id, orderId, orderItemId: unit.orderItemId, fulfillmentUnitId: unit.id, quantity: 1,
    })) });
    return shipment;
  });
  await CacheService.incrementOrderVersion({ scope: 'order.shipment', reference: orderId });
  return shipment;
}

export async function transitionOrderShipment(orderId: string, shipmentId: string, command:
  { status: 'SHIPPED'; carrier: string; trackingNumber: string } | { status: 'DELIVERED' | 'CANCELLED' }) {
  const shipment = await prisma.$transaction(async tx => {
    await funded(tx, orderId);
    const current = await tx.shipment.findFirst({ where: { id: shipmentId, orderId, requestKey: { not: null } }, include: { items: { include: { unit: true } } } });
    if (!current) throw new ApiError('NOT_FOUND');
    if (current.status === command.status) {
      if (command.status === 'SHIPPED' && (current.carrier !== command.carrier || current.trackingNumber !== command.trackingNumber)) throw new ApiError('ORDER_IDEMPOTENCY_CONFLICT');
      return current;
    }
    if (current.status !== (command.status === 'DELIVERED' ? 'SHIPPED' : 'PENDING')) throw new ApiError('INVALID_ORDER_TRANSITION');
    const at = new Date();
    const result = await tx.shipment.update({ where: { id: shipmentId }, data: { status: command.status,
      ...(command.status === 'SHIPPED' ? { shippedAt: at, carrier: command.carrier, trackingNumber: command.trackingNumber }
        : command.status === 'DELIVERED' ? { deliveredAt: at } : {}),
    } });
    if (command.status === 'CANCELLED') await tx.shipmentItem.updateMany({ where: { shipmentId, releasedAt: null }, data: { releasedAt: at } });
    else for (const item of current.items) {
      if (!item.unit) throw new ApiError('INVALID_ORDER_TRANSITION');
      if (command.status === 'SHIPPED') {
        const last = await tx.fulfillmentExecution.findFirst({ where: { fulfillmentUnitId: item.unit.id }, orderBy: { sequence: 'desc' } });
        if (last && !['NOT_EXECUTED', 'FAILED_CONFIRMED'].includes(last.status)) throw new ApiError('INVALID_ORDER_TRANSITION');
        const key = confirmationDigest({ shipmentId, unitId: item.unit.id });
        await tx.fulfillmentExecution.create({ data: {
          fulfillmentUnitId: item.unit.id, shipmentItemId: item.id, sequence: (last?.sequence ?? 0) + 1,
          requestKey: key, inputDigest: Buffer.from(confirmationDigest(command), 'hex'), providerScope: 'manual-shipment', status: 'SUBMITTED',
        } });
      } else {
        const run = await tx.fulfillmentExecution.findFirst({ where: { shipmentItemId: item.id, status: 'SUBMITTED' } });
        if (!run) throw new ApiError('INVALID_ORDER_TRANSITION');
        const fact = { shipmentId, deliveredAt: at.toISOString() };
        await tx.fulfillmentObservation.create({ data: {
          executionId: run.id, sourceScope: run.providerScope, sourceEventKey: shipmentId + ':delivered', observedAt: at,
          evidenceDigest: Buffer.from(confirmationDigest(fact), 'hex'), evidence: fact, disposition: 'APPLIED', outcome: 'SUCCEEDED',
        } });
        await tx.fulfillmentExecution.update({ where: { id: run.id }, data: { status: 'SUCCEEDED', finalizedAt: at } });
      }
      await advance(tx, item.unit, command.status === 'DELIVERED' ? 'DELIVERED' : 'IN_PROGRESS');
    }
    return result;
  });
  await CacheService.incrementOrderVersion({ scope: 'order.shipment', reference: orderId });
  return shipment;
}
