import { randomUUID } from 'node:crypto';
import type { ProviderRefundRequest, Prisma } from '@prisma/client';
import { PLUGIN_CONTRACT_VERSIONS, refundV1Methods, refundProviderFactSchema, type RefundProviderRequest } from '@jiffoo/shared';
import { prisma } from '@/config/database';
import { CacheService } from '@/core/cache/service';
import { getDefaultInstance } from '@/core/extensions/registry';
import { callContract } from '@/core/extensions/runtime/plugin-runtime';
import { decimalToMinor } from '@/core/shared/money';
import { ApiError } from '@/utils/api-errors';
import { samePaymentAccount } from './provider-account';
import { assertOrderPaymentAccount } from './order-account-policy';
import {
  assertNoUnreconciledRefundExposure, assertRefundAvailable, canonicalRefundAllocations, captureRefundBalance, findRefundReplay, finishRefundJournal, lockRefundCapture,
  listOrderRefunds, refundAllocations, refundAmount, refundDto, refundFingerprint, refundRequestKey, type RefundCapture, type RefundInput,
} from './refunds';

const validMerchantAccount = async (capture: RefundCapture) => {
  const account = capture.providerAccount;
  if (!account || !capture.providerKey || !capture.providerPaymentId || (capture.order.classification === 'TEST' && account.environment !== 'test')) {
    throw new ApiError('FORBIDDEN');
  }
  const installation = await getDefaultInstance(capture.payment.paymentMethod);
  if (!installation?.enabled || installation.deletedAt || installation.taskDependencyUnavailable ||
    !await prisma.paymentProviderBinding.findUnique({ where: { installationId_providerKey: { installationId: installation.id, providerKey: capture.providerKey } } })) {
    throw new ApiError('PLUGIN_DISABLED');
  }
  const identity = { namespace: account.namespace, merchantAccount: account.merchantAccount, environment: account.environment as 'live' | 'test' };
  assertOrderPaymentAccount(capture.order, identity, capture.payment.paymentMethod);
  const declaration = refundV1Methods.describe.output.parse(await callContract(capture.payment.paymentMethod, 'refund', PLUGIN_CONTRACT_VERSIONS.refund, 'describe', { account: identity }));
  if (!samePaymentAccount(declaration.account, identity)) throw new ApiError('FORBIDDEN');
  return { identity, installation };
};

const captureInclude = { payment: true, order: true, providerAccount: true } satisfies Prisma.PaymentLedgerInclude;
const findCapture = (input: Pick<RefundInput, 'orderId' | 'captureId'>) =>
  prisma.paymentLedger.findFirst({ where: { id: input.captureId, orderId: input.orderId, eventType: 'SUCCEEDED' }, include: captureInclude });

export async function listOrderRefundsWithCapabilities(orderId: string) {
  const { captures } = await listOrderRefunds(orderId);
  const verdicts = new Map<string, Promise<boolean>>();
  return { captures: await Promise.all(captures.map(async balance => {
    const capture = BigInt(balance.remainingRefundableAmount) > 0n ? await findCapture({ orderId, captureId: balance.captureId }) : null;
    if (!capture?.providerKey || !capture.providerPaymentId) return { ...balance, canRequestProviderRefund: false };
    try {
      await assertNoUnreconciledRefundExposure(prisma, capture);
      const key = JSON.stringify([capture.payment.paymentMethod, capture.providerKey, capture.order.checkoutTerms]);
      let verdict = verdicts.get(key);
      if (!verdict) {
        verdict = validMerchantAccount(capture).then(() => true, () => false);
        verdicts.set(key, verdict);
      }
      return { ...balance, canRequestProviderRefund: await verdict };
    } catch {
      return { ...balance, canRequestProviderRefund: false };
    }
  })) };
}

function publicRequest(row: ProviderRefundRequest) {
  return { id: row.id, refundId: row.refundId, status: row.status, attempts: row.attempts,
    nextReconcileAt: row.nextReconcileAt?.toISOString() ?? null, terminalAt: row.terminalAt?.toISOString() ?? null,
    failureCode: row.failureCode };
}

export async function getProviderRefundRequest(orderId: string, requestId: string) {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(requestId)) throw new ApiError('NOT_FOUND');
  const row = await prisma.providerRefundRequest.findFirst({ where: { id: requestId, refund: { orderId } }, include: { refund: true } });
  if (!row) throw new ApiError('NOT_FOUND');
  return { request: publicRequest(row), refund: refundDto(row.refund) };
}

export async function reserveProviderRefund(input: RefundInput & { currency: string }) {
  const mode = input.mode ?? 'PARTIAL';
  const fingerprint = refundFingerprint('PROVIDER_REQUESTED', input.captureId, mode, input.amount ?? null, input.currency, input.reason ?? null, canonicalRefundAllocations(input.allocations));
  const tryReserve = (compatible?: Awaited<ReturnType<typeof validMerchantAccount>>) => prisma.$transaction(async tx => {
    const capture = await lockRefundCapture(tx, input.orderId, input.captureId);
    if (input.currency !== capture.currency) throw new ApiError('VALIDATION_ERROR');
    const replay = await findRefundReplay(tx, input, fingerprint);
    if (replay) {
      const request = await tx.providerRefundRequest.findUnique({ where: { refundId: replay.id } });
      if (!request) throw new ApiError('PAYMENT_IDEMPOTENCY_CONFLICT');
      return { request: publicRequest(request), refund: refundDto(replay), replayed: true };
    }
    if (!compatible) return null;
    if (!capture.providerAccount || !capture.providerKey || !samePaymentAccount(compatible.identity, {
      namespace: capture.providerAccount.namespace, merchantAccount: capture.providerAccount.merchantAccount,
      environment: capture.providerAccount.environment as 'live' | 'test',
    }) || (capture.order.classification === 'TEST' && compatible.identity.environment !== 'test')) throw new ApiError('FORBIDDEN');
    assertOrderPaymentAccount(capture.order, compatible.identity, capture.payment.paymentMethod);
    const installation = await getDefaultInstance(capture.payment.paymentMethod, tx);
    if (!installation?.enabled || installation.deletedAt || installation.taskDependencyUnavailable
      || installation.id !== compatible.installation.id || installation.protectionGeneration !== compatible.installation.protectionGeneration
      || !await tx.paymentProviderBinding.findUnique({ where: { installationId_providerKey: { installationId: installation.id, providerKey: capture.providerKey } } })) {
      throw new ApiError('PLUGIN_DISABLED');
    }
    await assertNoUnreconciledRefundExposure(tx, capture);
    const { available } = await captureRefundBalance(tx, capture);
    if (capture.refundRequired) throw new ApiError('VALIDATION_ERROR');
    const amount = mode === 'FULL' ? available : refundAmount(input.amount ?? '', input.currency);
    assertRefundAvailable(amount, available);
    const { allocations, basis } = await refundAllocations(tx, capture, amount, mode, input.allocations);
    const refund = await tx.refund.create({ data: {
      paymentId: capture.paymentId, paymentLedgerId: capture.id, orderId: capture.orderId, amount, currency: capture.currency,
      origin: 'PROVIDER_REQUESTED', purpose: 'ORDER_REFUND', mode, status: 'PENDING', providerKey: capture.providerKey, provider: capture.payment.paymentMethod,
      idempotencyKey: refundRequestKey(input.idempotencyKey), requestFingerprint: fingerprint, reason: input.reason,
      metadata: { actorId: input.actorId, actorType: 'admin', ...(basis ? { allocationBasis: basis } : {}) },
    } });
    await tx.refundAllocation.createMany({ data: allocations.map(row => ({ ...row, refundId: refund.id })) });
    const request = await tx.providerRefundRequest.create({ data: { refundId: refund.id, providerKey: capture.providerKey, providerRequestKey: `refund:${refund.id}` } });
    return { request: publicRequest(request), refund: refundDto(refund), replayed: false };
  });
  // An exact replay still works after the installation becomes unavailable.
  const replay = await tryReserve();
  if (replay) return replay;
  const capture = await findCapture(input);
  if (!capture) throw new ApiError('NOT_FOUND');
  const result = await tryReserve(await validMerchantAccount(capture));
  if (!result) throw new ApiError('FORBIDDEN');
  return result;
}

const resumeDelay = 60_000;
const leaseMs = 120_000;

export async function reconcileProviderRefundRequests(worker: string, limit = 10): Promise<number> {
  // This column starts on the database clock (DEFAULT now()). Discovery and
  // the fenced claim must use that same clock, even on hosts with clock skew.
  const ids = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM public.provider_refund_requests
    WHERE status IN ('QUEUED','SUBMITTING','PENDING','UNKNOWN')
      AND "nextReconcileAt" <= clock_timestamp() AND ("leaseUntil" IS NULL OR "leaseUntil" <= clock_timestamp())
    ORDER BY "nextReconcileAt", id
    LIMIT ${Math.max(1, Math.min(50, limit))}
  `;
  let processed = 0;
  for (const { id } of ids) {
    const claim = await prisma.$transaction(async tx => {
      const locked = await tx.$queryRaw<ProviderRefundRequest[]>`
        SELECT * FROM public.provider_refund_requests WHERE id = ${id}::uuid
          AND status IN ('QUEUED','SUBMITTING','PENDING','UNKNOWN')
          AND "nextReconcileAt" <= clock_timestamp() AND ("leaseUntil" IS NULL OR "leaseUntil" <= clock_timestamp())
        FOR UPDATE SKIP LOCKED
      `;
      const previous = locked[0];
      if (!previous) return;
      if (previous.status === 'QUEUED') {
        const refund = await tx.refund.findUniqueOrThrow({ where: { id: previous.refundId }, include: { allocations: true, capture: true } });
        if (refund.origin !== 'PROVIDER_REQUESTED' || refund.purpose === 'EXTERNAL_RECONCILIATION' ||
          (!refund.purpose && (!refund.allocations.length || refund.allocations.some(row =>
            refund.capture.refundRequired !== (row.kind === 'UNALLOCATED'))))) {
          await tx.providerRefundRequest.update({ where: { id }, data: {
            failureCode: 'REFUND_ALLOCATION_REVIEW_REQUIRED', nextReconcileAt: new Date(Date.now() + 60 * resumeDelay),
          } });
          return;
        }
      }
      const token = randomUUID();
      const submit = previous.status === 'QUEUED';
      const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
      const row = await tx.providerRefundRequest.update({ where: { id }, data: {
        status: submit ? 'SUBMITTING' : previous.status === 'SUBMITTING' ? 'UNKNOWN' : previous.status,
        attempts: { increment: 1 }, claimedBy: worker, claimToken: token,
        lastAttemptAt: now, leaseUntil: new Date(now.getTime() + leaseMs),
      }, include: { refund: true } });
      return { row, token, submit };
    });
    if (!claim) continue;
    processed++;
    const { row, token, submit } = claim;
    let possibleSubmission = !submit;
    try {
      const capture = await findCapture({ orderId: row.refund.orderId, captureId: row.refund.paymentLedgerId });
      if (!capture || capture.providerKey !== row.providerKey || !capture.providerPaymentId) throw new ApiError('FORBIDDEN');
      const { identity } = await validMerchantAccount(capture);
      const request: RefundProviderRequest = {
        account: identity, providerPaymentId: capture.providerPaymentId, providerRequestKey: row.providerRequestKey,
        amount: String(decimalToMinor(row.refund.amount.toFixed(), row.refund.currency)), currency: row.refund.currency,
      };
      if (submit) {
        // A verified external refund can conflict with a queued local
        // reservation. Never initiate a new movement while it is in review.
        await prisma.$transaction(async tx => {
          const locked = await lockRefundCapture(tx, row.refund.orderId, row.refund.paymentLedgerId);
          await assertNoUnreconciledRefundExposure(tx, locked);
          const { available } = await captureRefundBalance(tx, locked, row.refundId);
          assertRefundAvailable(row.refund.amount, available);
          if (!locked.refundRequired) {
            const saved = await tx.refundAllocation.findMany({ where: { refundId: row.refundId } });
            const mode = row.refund.mode ?? 'PARTIAL';
            if (mode === 'FULL' && !row.refund.amount.eq(available)) throw new ApiError('PAYMENT_REQUIRES_REVIEW');
            const review = await refundAllocations(tx, locked, row.refund.amount, mode, mode === 'FULL' ? undefined : saved.map(allocation => ({
              kind: allocation.kind === 'ORDER_TAX' ? 'SHIPPING_TAX' : allocation.kind,
              orderItemId: allocation.orderItemId ?? undefined, unitId: allocation.fulfillmentUnitId ?? undefined,
              amount: String(decimalToMinor(allocation.amount.toFixed(), locked.currency)), quantity: allocation.quantity ?? undefined,
            })), row.refundId);
            if (mode === 'FULL' && (review.allocations.length !== saved.length || review.allocations.some(allocation =>
              !saved.some(original => original.componentKey === allocation.componentKey && original.amount.eq(allocation.amount))))) {
              throw new ApiError('PAYMENT_REQUIRES_REVIEW');
            }
          }
        });
      }
      // A lease denotes a possible external side effect. SUBMITTING after a
      // crash is recovered by query, never sent as a fresh refund.
      const source = submit ? 'REQUEST_RESPONSE' : 'QUERY';
      possibleSubmission = true;
      const fact = refundProviderFactSchema.parse(await callContract(
        capture.payment.paymentMethod, 'refund', PLUGIN_CONTRACT_VERSIONS.refund, submit ? 'request' : 'queryByRequestKey', request,
        { kind: 'provider-refund-request', id },
      ));
      const outcome = await prisma.$transaction(async tx => {
        const locked = await lockRefundCapture(tx, row.refund.orderId, row.refund.paymentLedgerId);
        const found = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM public.provider_refund_requests WHERE id = ${id}::uuid AND "claimToken" = ${token}::uuid
            AND "leaseUntil" > clock_timestamp() FOR UPDATE
        `;
        if (!found.length) return false;
        const refund = await tx.refund.findUniqueOrThrow({ where: { id: row.refundId } });
        if (refund.status !== 'PENDING') return false;
        const match = samePaymentAccount(fact.account, request.account) && fact.providerPaymentId === request.providerPaymentId
          && fact.providerRequestKey === request.providerRequestKey && fact.amount === request.amount && fact.currency === request.currency
          && (!refund.providerRefundId || !fact.providerRefundId || refund.providerRefundId === fact.providerRefundId);
        if (fact.providerRefundId) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('jiffoo-provider-refund'), hashtext(${JSON.stringify([row.providerKey, fact.providerRefundId])}))`;
        }
        const providerCollision = fact.providerRefundId
          ? await tx.refund.findUnique({ where: { providerKey_providerRefundId: { providerKey: row.providerKey, providerRefundId: fact.providerRefundId } } })
          : null;
        const verified = match && (!providerCollision || providerCollision.id === refund.id);
        const serialized = { ...fact } satisfies Prisma.InputJsonObject;
        const evidenceDigest = refundFingerprint(serialized);
        const observation = await tx.refundObservation.upsert({
          where: { providerKey_source_evidenceDigest: { providerKey: row.providerKey, source, evidenceDigest } },
          update: {},
          create: { providerKey: row.providerKey, captureId: locked.id, source, providerEventId: fact.providerEventId,
            providerPaymentId: fact.providerPaymentId, providerRequestKey: fact.providerRequestKey, providerRefundId: fact.providerRefundId,
            amount: refundAmount(fact.amount, fact.currency), currency: fact.currency, observedStatus: fact.status,
            verification: verified ? 'VERIFIED' : 'MISMATCH', mismatchCode: verified ? undefined : 'REFUND_FACT_MISMATCH',
            observedAt: new Date(fact.observedAt), evidenceDigest, evidence: serialized },
        });
        const terminal = verified && observation.verification === 'VERIFIED' && fact.requestClosed &&
          ['SUCCEEDED','FAILED','CANCELLED','NOT_FOUND'].includes(fact.status);
        const status = terminal ? fact.status === 'NOT_FOUND' ? 'FAILED' : fact.status === 'PENDING' ? 'UNKNOWN' : fact.status
          : verified && fact.status === 'PENDING' ? 'PENDING' : 'UNKNOWN';
        if (terminal && status === 'SUCCEEDED') {
          const completed = await tx.refund.update({ where: { id: refund.id }, data: { status: 'COMPLETED',
            providerRefundId: fact.providerRefundId, completionObservationId: observation.id, completedAt: new Date() } });
          await finishRefundJournal(tx, locked, completed);
        } else if (terminal && (status === 'FAILED' || status === 'CANCELLED')) {
          await tx.refund.update({ where: { id: refund.id }, data: { status, providerRefundId: fact.providerRefundId ?? undefined } });
        } else if (verified && fact.providerRefundId) {
          await tx.refund.update({ where: { id: refund.id }, data: { providerRefundId: fact.providerRefundId } });
        }
        const [{ now }] = await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
        await tx.providerRefundRequest.update({ where: { id }, data: {
          status, terminalAt: terminal ? now : null, failureCode: !verified ? 'REFUND_FACT_MISMATCH' : status === 'FAILED' ? 'PROVIDER_REFUND_FAILED' : null,
          nextReconcileAt: terminal ? null : new Date(now.getTime() + resumeDelay), claimToken: null, claimedBy: null, leaseUntil: null,
        } });
        return terminal;
      });
      if (outcome) await CacheService.incrementOrderVersion({ scope: 'payment.refund', reference: row.refund.orderId });
    } catch {
      // A timeout, transport break, unavailable installation, or an
      // unverified reply cannot release the reservation or retry submission.
      const [{ now }] = await prisma.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`;
      await prisma.providerRefundRequest.updateMany({ where: { id, claimToken: token }, data: {
        status: possibleSubmission ? 'UNKNOWN' : 'QUEUED',
        failureCode: possibleSubmission ? 'REFUND_RESULT_UNKNOWN' : 'REFUND_ADAPTER_UNAVAILABLE',
        nextReconcileAt: new Date(now.getTime() + resumeDelay), claimToken: null, claimedBy: null, leaseUntil: null,
      } });
    }
  }
  return processed;
}
