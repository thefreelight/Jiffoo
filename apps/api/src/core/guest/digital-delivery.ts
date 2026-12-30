import { randomUUID } from 'node:crypto';
import type { DigitalDeliveryOperation, DigitalDeliveryV1Input } from '@jiffoo/shared';
import { prisma } from '@/config/database';
import { lockActiveCustomer } from '@/core/account/address-book';
import { lockDigitalDeliveryInstallation } from '@/core/extensions/registry';
import { callDigitalDelivery } from '@/core/extensions/runtime/plugin-runtime';
import { readDigitalDeliveryExecution } from '@/core/order/fulfillment';
import { lockOrder } from '@/core/shared/locks';
import { ApiError } from '@/utils/api-errors';
import { lockGuestDeliveryProof, type GuestAccess } from './service';

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Actor = { kind: 'ACCOUNT'; userId: string; sessionVersion: number; expiresAt: number } |
  { kind: 'GUEST'; access: GuestAccess };
type Reference = { orderId: string; unitId: string };
type Authorization = DigitalDeliveryV1Input<DigitalDeliveryOperation>['authorization'];
const admissionLifetimeMs = 30_000;

async function readAuthority(tx: Tx, ref: Reference, actor: Actor) {
  // Same order as claiming and account closure.
  if (actor.kind === 'ACCOUNT') await lockActiveCustomer(tx, actor.userId);
  await lockOrder(tx, ref.orderId);
  const order = await tx.order.findFirst({
    where: { id: ref.orderId, advancedOrderVersion: 1, status: { not: 'CANCELLED' } },
    select: { userId: true, claimedAt: true },
  });
  if (!order) throw new ApiError('NOT_FOUND');
  let subject: Authorization['subject'];
  let proofIdentity: string;
  let expiresAt: number;
  if (actor.kind === 'ACCOUNT') {
    if (order.userId !== actor.userId) throw new ApiError('NOT_FOUND');
    const owner = await tx.user.findUnique({ where: { id: actor.userId }, select: { sessionVersion: true } });
    if (!owner || owner.sessionVersion !== actor.sessionVersion) throw new ApiError('UNAUTHORIZED');
    subject = { kind: 'ACCOUNT', customerId: actor.userId };
    proofIdentity = `account:${actor.sessionVersion}`;
    expiresAt = actor.expiresAt;
  } else {
    if (order.userId || order.claimedAt) throw new ApiError('NOT_FOUND');
    const proof = await lockGuestDeliveryProof(tx, ref.orderId, actor.access);
    subject = { kind: 'GUEST' };
    proofIdentity = `${proof.kind}:${proof.id}`;
    expiresAt = proof.expiresAt.getTime();
  }
  const execution = await readDigitalDeliveryExecution(tx, ref.orderId, ref.unitId);
  const installation = await lockDigitalDeliveryInstallation(tx, execution.installationId);
  if (!installation) throw new ApiError('NOT_FOUND');
  const claimedAt = order.claimedAt?.toISOString() ?? null;
  const ownershipRevision = JSON.stringify([order.userId, claimedAt]);
  if (expiresAt <= Date.now()) throw new ApiError('NOT_FOUND');
  return { installation, execution, claimedAt, ownershipRevision, subject, proofIdentity, expiresAt };
}

export async function accessDigitalDelivery(
  ref: Reference, actor: Actor, capability: DigitalDeliveryOperation, payload: Record<string, unknown>,
) {
  const admitted = await prisma.$transaction(tx => readAuthority(tx, ref, actor));
  const expiresAt = Math.min(admitted.expiresAt, Date.now() + admissionLifetimeMs);
  const { installation } = admitted;
  const authorization: Authorization = {
    ...ref, installationId: installation.id, capability, requestId: randomUUID(),
    expiresAt: new Date(expiresAt).toISOString(), subject: admitted.subject,
    ownershipRevision: admitted.ownershipRevision, claimedAt: admitted.claimedAt,
  };

  // Plugin business work runs without a Core transaction. Its candidate result is private
  // until the second transaction commits. A rejected candidate may have consumed a plugin session.
  const candidate = await callDigitalDelivery(installation.pluginSlug,
    { generation: installation.protectionGeneration, zipHash: installation.zipHash }, { authorization, payload });
  await prisma.$transaction(async tx => {
    const current = await readAuthority(tx, ref, actor);
    if (Date.now() >= expiresAt || current.ownershipRevision !== admitted.ownershipRevision ||
      current.proofIdentity !== admitted.proofIdentity || current.execution.id !== admitted.execution.id ||
      current.execution.unitRevision !== admitted.execution.unitRevision ||
      current.installation.id !== installation.id || current.installation.pluginSlug !== installation.pluginSlug ||
      current.installation.zipHash !== installation.zipHash ||
      current.installation.protectionGeneration !== installation.protectionGeneration) {
      throw new ApiError('NOT_FOUND');
    }
  });
  return candidate.payload;
}
