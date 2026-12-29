import { Prisma, type Refund } from '@prisma/client';
import type { ObservedRefundFact } from '@jiffoo/shared';
import { prisma } from '@/config/database';
import { getDefaultInstance } from '@/core/extensions/registry';
import { ApiError } from '@/utils/api-errors';
import { captureRefundBalance, finishRefundJournal, lockRefundCapture, refundAmount, refundFingerprint } from './refunds';

/** Accept facts only from the host-verified refund adapter, never an admin payload. */
export async function applyVerifiedRefundWebhook(provider: string, fact: ObservedRefundFact, installation: {
  id: string; protectionGeneration: bigint;
}): Promise<boolean> {
  const canonical = await prisma.paymentProviderAccount.findUnique({ where: { namespace_merchantAccount_environment: fact.account } });
  if (!canonical) throw new ApiError('FORBIDDEN');
  const key = canonical.providerKey;
  const target = await prisma.paymentLedger.findUnique({
    where: { providerKey_providerPaymentId: { providerKey: key, providerPaymentId: fact.providerPaymentId } },
  });
  const amount = refundAmount(fact.amount, fact.currency);
  return prisma.$transaction(async tx => {
    const capture = target?.eventType === 'SUCCEEDED' ? await lockRefundCapture(tx, target.orderId, target.id) : null;
    const latest = await getDefaultInstance(provider, tx);
    if (!latest?.enabled || latest.deletedAt || latest.taskDependencyUnavailable || latest.id !== installation.id ||
      latest.protectionGeneration !== installation.protectionGeneration || !await tx.paymentProviderBinding.findUnique({
        where: { installationId_providerKey: { installationId: latest.id, providerKey: key } },
      })) throw new ApiError('FORBIDDEN');

    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('jiffoo-provider-refund'), hashtext(${JSON.stringify([key, fact.providerRefundId])}))`;
    const current = await tx.refund.findUnique({ where: { providerKey_providerRefundId: { providerKey: key, providerRefundId: fact.providerRefundId } } });
    const active = fact.providerRequestKey ? await tx.providerRefundRequest.findUnique({
      where: { providerKey_providerRequestKey: { providerKey: key, providerRequestKey: fact.providerRequestKey } }, include: { refund: true },
    }) : null;
    let mismatch: string | null = !capture ? 'REFUND_CAPTURE_NOT_FOUND'
      : capture.payment.paymentMethod !== provider || capture.currency !== fact.currency || (capture.order.classification === 'TEST' && canonical.environment !== 'test')
        ? 'REFUND_CAPTURE_MISMATCH' : null;
    const known = active?.refund ?? current;
    if (capture && (!amount.lte(capture.amount) || known && (known.paymentLedgerId !== capture.id || !known.amount.eq(amount)
      || !!known.providerRefundId && known.providerRefundId !== fact.providerRefundId || !!current && current.id !== known.id
      || known.origin === 'PROVIDER_REQUESTED' && !active))) mismatch = 'REFUND_FACT_MISMATCH';
    if (capture && !mismatch && !known && (fact.status === 'PENDING' || fact.status === 'SUCCEEDED')) {
      if (amount.gt((await captureRefundBalance(tx, capture)).available)) mismatch = 'REFUND_BALANCE_CONFLICT';
      else if (await tx.refund.findFirst({ where: { paymentLedgerId: capture.id, origin: 'OFFLINE_RECORDED', reference: fact.providerRefundId } })) {
        mismatch = 'REFUND_OFFLINE_REFERENCE_CONFLICT';
      }
    }
    const evidence = { ...fact } satisfies Prisma.InputJsonObject;
    const digest = refundFingerprint(evidence);
    const duplicate = await tx.refundObservation.findUnique({
      where: { providerKey_source_evidenceDigest: { providerKey: key, source: 'WEBHOOK', evidenceDigest: digest } },
    });
    if (duplicate) return false;
    const observation = await tx.refundObservation.create({ data: {
      providerKey: key, captureId: capture?.id, source: 'WEBHOOK', providerEventId: fact.providerEventId,
      providerPaymentId: fact.providerPaymentId, providerRefundId: fact.providerRefundId, providerRequestKey: fact.providerRequestKey,
      amount, currency: fact.currency, observedStatus: fact.status, observedAt: new Date(fact.observedAt),
      verification: mismatch ? 'MISMATCH' : 'VERIFIED', mismatchCode: mismatch, evidenceDigest: digest, evidence,
    } });
    if (!capture || mismatch) return false;
    if (active) {
      // A verified webhook wakes the existing request. The worker rechecks it
      // by the persisted request key and settles with its fencing token.
      await tx.providerRefundRequest.updateMany({ where: { id: active.id, status: { in: ['PENDING', 'UNKNOWN'] } },
        data: { nextReconcileAt: new Date() } });
      return false;
    }
    if (current && current.status !== 'PENDING') return false;
    if (fact.status === 'FAILED' || fact.status === 'CANCELLED' || fact.status === 'NOT_FOUND') {
      if (current && fact.requestClosed) {
        await tx.refund.update({ where: { id: current.id }, data: { status: fact.status === 'CANCELLED' ? 'CANCELLED' : 'FAILED' } });
      }
      return false;
    }
    const completed = fact.status === 'SUCCEEDED' && fact.requestClosed;
    const settlement = { status: completed ? 'COMPLETED' as const : 'PENDING' as const,
      completedAt: completed ? new Date() : null, completionObservationId: completed ? observation.id : null };
    let refund: Refund;
    if (current) refund = await tx.refund.update({ where: { id: current.id }, data: settlement });
    else {
      refund = await tx.refund.create({ data: {
        orderId: capture.orderId, paymentId: capture.paymentId, paymentLedgerId: capture.id, amount, currency: fact.currency,
        origin: 'PROVIDER_OBSERVED', purpose: capture.refundRequired ? 'EXCESS_CAPTURE' : 'EXTERNAL_RECONCILIATION',
        originObservationId: observation.id, provider: capture.payment.paymentMethod, providerKey: key, providerRefundId: fact.providerRefundId,
        idempotencyKey: `core:observed-refund:${refundFingerprint(key, fact.providerRefundId).toString('hex')}`, ...settlement,
      } });
      await tx.refundAllocation.create({ data: { refundId: refund.id, orderId: capture.orderId, componentKey: 'UNALLOCATED', kind: 'UNALLOCATED', amount } });
    }
    if (completed) await finishRefundJournal(tx, capture, refund);
    return true;
  });
}
