import { createHash } from 'node:crypto';
import { Prisma, type Refund } from '@prisma/client';
import { prisma } from '@/config/database';
import { applyOrderRefund, readPaymentOrderCustomer, readRefundAllocationItems } from '@/core/order/payment-boundary';
import { lockOrder, lockPayment } from '@/core/shared/locks';
import { decimalToMinor, isStoreCurrency, minorToDecimal } from '@/core/shared/money';
import { emitEvent } from '@/infra/events/emit';
import { ApiError } from '@/utils/api-errors';
import { writePaymentAudit } from './service';

export type RefundAllocationInput = {
  kind: 'ITEM_MERCHANDISE' | 'ITEM_TAX' | 'SHIPPING' | 'ORDER_TAX' | 'UNALLOCATED';
  orderItemId?: string;
  amount: string;
  quantity?: number;
};

export type RefundInput = {
  orderId: string;
  captureId: string;
  idempotencyKey: string;
  actorId: string;
  amount?: string;
  currency?: string;
  reason?: string;
  allocations?: RefundAllocationInput[];
};

const captureInclude = { payment: true, order: true, providerAccount: true } satisfies Prisma.PaymentLedgerInclude;
export type RefundCapture = Prisma.PaymentLedgerGetPayload<{ include: typeof captureInclude }>;
export type RefundTx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export function refundFingerprint(...fields: unknown[]) {
  return createHash('sha256').update(JSON.stringify(fields)).digest();
}

export function canonicalRefundAllocations(allocations?: RefundAllocationInput[]) {
  if (allocations === undefined) return [];
  if (!Array.isArray(allocations) || allocations.length > 100 || allocations.some(row => !row || typeof row !== 'object')) throw new ApiError('VALIDATION_ERROR');
  return allocations.map(row => [row.kind, row.orderItemId ?? null, row.amount, row.quantity ?? null] as const)
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

export function refundRequestKey(value: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 128 || value.trim().startsWith('core:observed-refund:')) {
    throw new ApiError('VALIDATION_ERROR');
  }
  return value.trim();
}

export function refundAmount(value: string, currency: string) {
  if (!isStoreCurrency(currency) || typeof value !== 'string' || !/^[1-9][0-9]{0,15}$/.test(value)) throw new ApiError('VALIDATION_ERROR');
  try { return new Prisma.Decimal(minorToDecimal(Number(value), currency)); }
  catch { throw new ApiError('VALIDATION_ERROR'); }
}

function minor(amount: Prisma.Decimal, currency: string) {
  return String(decimalToMinor(amount.toFixed(), currency));
}

export async function lockRefundCapture(tx: RefundTx, orderId: string, captureId: string) {
  await lockOrder(tx, orderId);
  const reference = await tx.paymentLedger.findFirst({ where: { id: captureId, orderId, eventType: 'SUCCEEDED' }, select: { paymentId: true } });
  if (!reference) throw new ApiError('NOT_FOUND');
  await lockPayment(tx, reference.paymentId);
  await tx.$queryRaw`SELECT id FROM public.payment_ledger WHERE id = ${captureId} FOR UPDATE`;
  const capture = await tx.paymentLedger.findFirst({ where: { id: captureId, orderId, eventType: 'SUCCEEDED' }, include: captureInclude });
  if (!capture || !capture.providerKey || !capture.providerPaymentId || capture.providerKey !== capture.payment.providerKey
    || capture.currency !== capture.payment.currency || capture.orderId !== capture.payment.orderId) throw new ApiError('VALIDATION_ERROR');
  return capture;
}

export async function captureRefundBalance(tx: Pick<RefundTx, 'refund'>, capture: { id: string; amount: Prisma.Decimal }) {
  const totals = await tx.refund.groupBy({ by: ['status'], where: { paymentLedgerId: capture.id, status: { in: ['PENDING', 'COMPLETED'] } }, _sum: { amount: true } });
  const completed = totals.find(row => row.status === 'COMPLETED')?._sum.amount ?? new Prisma.Decimal(0);
  const pending = totals.find(row => row.status === 'PENDING')?._sum.amount ?? new Prisma.Decimal(0);
  return { completed, pending, available: capture.amount.minus(completed).minus(pending) };
}

export async function findRefundReplay(tx: RefundTx, input: RefundInput, fingerprint: Uint8Array, historical?: (refund: Refund) => boolean) {
  const key = refundRequestKey(input.idempotencyKey);
  // Different orders can present the same key concurrently. Serialize lookup
  // without dropping the order > payment > capture row-lock discipline.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('jiffoo-refund-idempotency'), hashtext(${key}))`;
  const existing = await tx.refund.findUnique({ where: { idempotencyKey: key } });
  if (!existing) return null;
  if (existing.paymentLedgerId !== input.captureId || existing.orderId !== input.orderId
    || !(existing.requestFingerprint ? Buffer.from(existing.requestFingerprint).equals(fingerprint) : historical?.(existing))) {
    throw new ApiError('PAYMENT_IDEMPOTENCY_CONFLICT');
  }
  return existing;
}

export function assertRefundAvailable(amount: Prisma.Decimal, available: Prisma.Decimal) {
  if (amount.lte(0) || amount.gt(available)) throw new ApiError('PAYMENT_IDEMPOTENCY_CONFLICT');
}

export async function assertNoUnreconciledRefundExposure(tx: Pick<RefundTx, 'refundObservation'>, capture: RefundCapture) {
  const unresolved = await tx.refundObservation.findFirst({ where: {
    captureId: capture.id, verification: 'MISMATCH', mismatchCode: 'REFUND_BALANCE_CONFLICT',
    observedStatus: { in: ['PENDING', 'SUCCEEDED'] },
  }, select: { id: true } });
  if (unresolved) throw new ApiError('PAYMENT_REQUIRES_REVIEW');
}

export async function refundAllocations(tx: RefundTx, capture: RefundCapture, amount: Prisma.Decimal, requested?: RefundAllocationInput[]) {
  if (!requested?.length) return [{ componentKey: 'UNALLOCATED', kind: 'UNALLOCATED' as const, orderId: capture.orderId, amount }];
  if (capture.refundRequired || requested.length > 100 || requested.some(item => !item || typeof item !== 'object')) throw new ApiError('VALIDATION_ERROR');
  const allocations = requested.map(row => {
    const hasItem = row.kind === 'ITEM_MERCHANDISE' || row.kind === 'ITEM_TAX';
    if (!['ITEM_MERCHANDISE', 'ITEM_TAX', 'SHIPPING', 'ORDER_TAX', 'UNALLOCATED'].includes(row.kind)
      || hasItem !== !!row.orderItemId
      || (row.quantity !== undefined && (row.kind !== 'ITEM_MERCHANDISE' || !Number.isSafeInteger(row.quantity) || row.quantity <= 0))) throw new ApiError('VALIDATION_ERROR');
    return { componentKey: row.orderItemId ? `${row.kind}:${row.orderItemId}` : row.kind, kind: row.kind,
      orderId: capture.orderId, orderItemId: row.orderItemId, amount: refundAmount(row.amount, capture.currency), quantity: row.quantity };
  });
  if (new Set(allocations.map(row => row.componentKey)).size !== allocations.length
    || !allocations.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0)).eq(amount)) throw new ApiError('VALIDATION_ERROR');
  const items = await readRefundAllocationItems(tx, capture.orderId);
  const existing = await tx.refundAllocation.groupBy({ by: ['componentKey', 'kind'], where: {
    orderId: capture.orderId, refund: { status: { in: ['PENDING', 'COMPLETED'] }, capture: { refundRequired: false } },
  }, _sum: { amount: true, quantity: true } });
  for (const row of allocations) {
    if (row.kind === 'UNALLOCATED') continue;
    const item = items.find(candidate => candidate.id === row.orderItemId);
    if (row.orderItemId && !item) throw new ApiError('VALIDATION_ERROR');
    const taxInclusive = capture.order.taxInclusive;
    const budget = row.kind === 'ITEM_MERCHANDISE' && item ? item.lineTotal.minus(item.discountAmount)
      : row.kind === 'ITEM_TAX' && item ? (taxInclusive ? new Prisma.Decimal(0) : item.taxAmount)
      : row.kind === 'SHIPPING' ? capture.order.shippingAmount
      : taxInclusive ? new Prisma.Decimal(0) : capture.order.taxAmount.minus(items.reduce((sum, line) => sum.plus(line.taxAmount), new Prisma.Decimal(0)));
    const used = existing.find(candidate => candidate.componentKey === row.componentKey)?._sum;
    if (row.amount.plus(used?.amount ?? 0).gt(budget) || (row.quantity !== undefined && row.quantity + (used?.quantity ?? 0) > (item?.quantity ?? 0))) {
      throw new ApiError('PAYMENT_IDEMPOTENCY_CONFLICT');
    }
  }
  return allocations;
}

export async function finishRefundJournal(tx: RefundTx, capture: RefundCapture, refund: Refund, actorId?: string) {
  await tx.refundLedger.create({ data: {
    refundId: refund.id, paymentId: capture.paymentId, orderId: capture.orderId, eventType: 'SUCCEEDED',
    amount: refund.amount, currency: refund.currency, provider: refund.provider, providerRefundId: refund.providerRefundId,
    idempotencyKey: refund.idempotencyKey,
  } });
  await tx.paymentLedger.create({ data: {
    refundId: refund.id, paymentId: capture.paymentId, orderId: capture.orderId, eventType: 'REFUNDED',
    amount: refund.amount, currency: refund.currency, provider: refund.provider, providerEventId: `refund:${refund.id}`,
    idempotencyKey: refund.idempotencyKey, manualReference: refund.origin === 'OFFLINE_RECORDED' ? refund.reference : null,
    actorType: actorId ? 'admin' : 'system',
  } });
  // Additional (unapplied) charges never change the order's sale state.
  if (capture.refundRequired) return;
  const accepted = await tx.paymentLedger.aggregate({ where: { orderId: capture.orderId, eventType: 'SUCCEEDED', refundRequired: false }, _sum: { amount: true } });
  const returned = await tx.refund.aggregate({ where: { orderId: capture.orderId, status: 'COMPLETED', capture: { refundRequired: false } }, _sum: { amount: true } });
  const fullyRefunded = (returned._sum.amount ?? new Prisma.Decimal(0)).gte(accepted._sum.amount ?? capture.amount);
  if (fullyRefunded && capture.order.paymentStatus === 'PAID') {
    await applyOrderRefund(tx, { orderId: capture.orderId, reason: refund.reason ?? undefined, actorId: actorId ?? 'refund-reconciliation', metadata: { refundId: refund.id } });
  }
  const rows = await tx.refundAllocation.findMany({ where: { refundId: refund.id } });
  const merchandise = rows.filter(row => row.kind === 'ITEM_MERCHANDISE');
  const knownMerchandise = merchandise.length > 0 && rows.every(row => row.kind !== 'UNALLOCATED') && merchandise.every(row => !!row.quantity);
  const payload = {
    id: capture.orderId, orderId: capture.orderId, orderNumber: capture.order.orderNumber,
    userId: capture.order.userId, refundId: refund.id, paymentId: capture.paymentId,
    amount: refund.amount.toNumber(), currency: refund.currency, fullyRefunded,
    reason: refund.reason ?? undefined, providerRefundId: refund.providerRefundId ?? undefined,
    merchandiseAllocation: knownMerchandise ? 'allocated' as const : 'unallocated' as const,
    ...(knownMerchandise ? { items: merchandise.map(row => ({
      orderItemId: row.orderItemId!, quantity: row.quantity!, merchandiseAmount: row.amount.toFixed(2),
    })) } : {}),
  };
  await emitEvent(tx, 'order.refunded', capture.order.userId ? 1 : 2, capture.orderId, payload);
}

export async function recordOfflineRefund(input: RefundInput & { referenceNamespace?: string; reference: string; requireUnapplied?: boolean }) {
  const reference = typeof input.reference === 'string' ? input.reference.trim() : '';
  if (!reference) throw new ApiError('PAYMENT_REFERENCE_REQUIRED');
  if (reference.length > 255 || (input.referenceNamespace !== undefined && (typeof input.referenceNamespace !== 'string'
    || !/^[A-Za-z0-9_.:-]{1,96}$/.test(input.referenceNamespace)))) throw new ApiError('VALIDATION_ERROR');
  return prisma.$transaction(async tx => {
    const capture = await lockRefundCapture(tx, input.orderId, input.captureId);
    if ((input.currency !== undefined && input.currency !== capture.currency) || (input.requireUnapplied && !capture.refundRequired)) throw new ApiError('VALIDATION_ERROR');
    const namespace = input.referenceNamespace ?? `CAPTURE:${capture.id}`;
    const fingerprint = refundFingerprint('OFFLINE_RECORDED', input.captureId, input.amount ?? null, capture.currency, namespace, reference, input.reason ?? null, canonicalRefundAllocations(input.allocations));
    const replay = await findRefundReplay(tx, input, fingerprint, historical =>
      historical.origin === 'OFFLINE_RECORDED' && historical.reference === reference && (input.amount === undefined || minor(historical.amount, capture.currency) === input.amount)
      && (!input.allocations?.length) && (!input.referenceNamespace || historical.manualReferenceNamespace === namespace) && (historical.reason ?? null) === (input.reason ?? null));
    if (replay) return { refund: replay, replayed: true };
    await assertNoUnreconciledRefundExposure(tx, capture);
    const { available } = await captureRefundBalance(tx, capture);
    const amount = input.amount === undefined ? available : refundAmount(input.amount, capture.currency);
    assertRefundAvailable(amount, available);
    const allocations = await refundAllocations(tx, capture, amount, input.allocations);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('jiffoo-refund-reference'), hashtext(${JSON.stringify([namespace, reference])}))`;
    if (await tx.refund.findUnique({ where: { manualReferenceNamespace_reference: { manualReferenceNamespace: namespace, reference } } })) {
      throw new ApiError('PAYMENT_IDEMPOTENCY_CONFLICT');
    }
    const refund = await tx.refund.create({ data: {
      paymentId: capture.paymentId, paymentLedgerId: capture.id, orderId: capture.orderId, amount, currency: capture.currency,
      origin: 'OFFLINE_RECORDED', status: 'COMPLETED', completedAt: new Date(), provider: capture.payment.paymentMethod,
      idempotencyKey: refundRequestKey(input.idempotencyKey), requestFingerprint: fingerprint, reference, manualReferenceNamespace: namespace,
      reason: input.reason, metadata: { actorId: input.actorId, actorType: 'admin', refundRequiredResolution: capture.refundRequired },
    } });
    await tx.refundAllocation.createMany({ data: allocations.map(allocation => ({ ...allocation, refundId: refund.id })) });
    await finishRefundJournal(tx, capture, refund, input.actorId);
    await writePaymentAudit(tx, {
      actorId: input.actorId, action: capture.refundRequired ? 'PAYMENT_REFUND_REQUIRED_RESOLVED' : 'OFFLINE_REFUND_RECORDED',
      targetType: 'payment', targetId: capture.paymentId,
      summary: { refundId: refund.id, providerPaymentId: capture.providerPaymentId, reference },
    });
    return { refund, replayed: false };
  });
}

export function refundDto(refund: Refund) {
  return { id: refund.id, captureId: refund.paymentLedgerId, paymentId: refund.paymentId, orderId: refund.orderId,
    amount: minor(refund.amount, refund.currency), currency: refund.currency, origin: refund.origin, status: refund.status,
    reference: refund.reference, providerRefundId: refund.providerRefundId, completedAt: refund.completedAt?.toISOString() ?? null };
}

export async function listOrderRefunds(orderId: string) {
  if (!await readPaymentOrderCustomer(prisma, orderId)) throw new ApiError('NOT_FOUND');
  return prisma.$transaction(async tx => {
    const captures = await tx.paymentLedger.findMany({ where: { orderId, eventType: 'SUCCEEDED' }, include: { refunds: { orderBy: { createdAt: 'asc' } } }, orderBy: { createdAt: 'asc' } });
    return { captures: captures.map(capture => {
      const completed = capture.refunds.filter(refund => refund.status === 'COMPLETED').reduce((sum, refund) => sum.plus(refund.amount), new Prisma.Decimal(0));
      const pending = capture.refunds.filter(refund => refund.status === 'PENDING').reduce((sum, refund) => sum.plus(refund.amount), new Prisma.Decimal(0));
      return { captureId: capture.id, paymentId: capture.paymentId, currency: capture.currency, refundRequired: capture.refundRequired,
        capturedAmount: minor(capture.amount, capture.currency), refundedAmount: minor(completed, capture.currency),
        pendingRefundAmount: minor(pending, capture.currency), remainingRefundableAmount: minor(capture.amount.minus(completed).minus(pending), capture.currency),
        refunds: capture.refunds.map(refundDto) };
    }) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
