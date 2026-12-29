import { createHash } from 'node:crypto';
import { Prisma, type Refund } from '@prisma/client';
import type { EventPayload } from '@jiffoo/shared';
import { prisma } from '@/config/database';
import { applyOrderRefund, readPaymentOrderCustomer, readRefundAllocationItems } from '@/core/order/payment-boundary';
import { lockOrder, lockPayment } from '@/core/shared/locks';
import { decimalToMinor, isStoreCurrency, minorToDecimal } from '@/core/shared/money';
import { emitEvent } from '@/infra/events/emit';
import { ApiError } from '@/utils/api-errors';
import { writePaymentAudit } from './service';

export type RefundAllocationInput = {
  kind: 'ITEM_MERCHANDISE' | 'ITEM_TAX' | 'SHIPPING' | 'SHIPPING_TAX' | 'UNALLOCATED';
  orderItemId?: string;
  unitId?: string;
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
  mode?: 'PARTIAL' | 'FULL';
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
  return allocations.map(row => [row.kind, row.orderItemId ?? null, row.amount, row.quantity ?? null, row.unitId ?? null] as const)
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

export async function captureRefundBalance(tx: Pick<RefundTx, 'refund'>, capture: { id: string; amount: Prisma.Decimal }, excludeRefundId?: string) {
  const totals = await tx.refund.groupBy({ by: ['status'], where: { paymentLedgerId: capture.id,
    status: { in: ['PENDING', 'COMPLETED'] }, ...(excludeRefundId ? { id: { not: excludeRefundId } } : {}) }, _sum: { amount: true } });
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

type RefundComponent = {
  componentKey: string;
  kind: RefundAllocationInput['kind'];
  orderId: string;
  orderItemId?: string;
  fulfillmentUnitId?: string;
  amount: Prisma.Decimal;
  quantity?: number;
};

export async function refundAllocations(tx: RefundTx, capture: RefundCapture, amount: Prisma.Decimal, mode: 'PARTIAL' | 'FULL' | null, requested?: RefundAllocationInput[], excludeRefundId?: string) {
  const unallocated = (value: Prisma.Decimal): RefundComponent => ({ componentKey: 'UNALLOCATED', kind: 'UNALLOCATED', orderId: capture.orderId, amount: value });
  if (capture.refundRequired) {
    if (mode || requested?.length) throw new ApiError('VALIDATION_ERROR');
    return { allocations: [unallocated(amount)], basis: undefined };
  }
  if (!mode || (mode === 'FULL' ? requested?.length : !requested?.length || requested.length > 100)) throw new ApiError('VALIDATION_ERROR');
  const zero = new Prisma.Decimal(0);
  const components = new Map<string, RefundComponent & { quantityLimit?: number }>();
  function component(kind: RefundComponent['kind'], budget: Prisma.Decimal, orderItemId?: string, unitId?: string, quantityLimit?: number) {
    const componentKey = [kind, orderItemId, unitId && 'unit', unitId].filter(Boolean).join(':');
    components.set(componentKey, { componentKey, kind, amount: Prisma.Decimal.max(zero, budget), orderId: capture.orderId,
      orderItemId, fulfillmentUnitId: unitId, quantityLimit });
  }
  const items = await readRefundAllocationItems(tx, capture.orderId);
  const decimals = (value: bigint) => new Prisma.Decimal(minorToDecimal(Number(value), capture.currency));
  const advanced = capture.order.advancedOrderVersion === 1;
  if (advanced) {
    const units = await tx.fulfillmentUnit.findMany({ where: { orderId: capture.orderId }, orderBy: [{ orderItemId: 'asc' }, { ordinal: 'asc' }] });
    for (const unit of units) {
      component('ITEM_MERCHANDISE', decimals(unit.merchandiseNetMinor), unit.orderItemId, unit.id, 1);
      component('ITEM_TAX', decimals(unit.itemTaxMinor), unit.orderItemId, unit.id, 1);
    }
    const terms = capture.order.checkoutTerms as { shippingNetMinor: string; shippingTaxMinor: string };
    component('SHIPPING', decimals(BigInt(terms.shippingNetMinor)));
    component('SHIPPING_TAX', decimals(BigInt(terms.shippingTaxMinor)));
  } else {
    for (const item of items) {
      component('ITEM_MERCHANDISE', item.lineTotal.minus(item.discountAmount).minus(capture.order.taxInclusive ? item.taxAmount : 0), item.id, undefined, item.quantity);
      component('ITEM_TAX', item.taxAmount, item.id);
    }
    const shipTax = capture.order.taxAmount.minus(items.reduce((sum, line) => sum.plus(line.taxAmount), zero));
    const gross = items.reduce((sum, line) => sum.plus(line.lineTotal), zero);
    const discounts = items.reduce((sum, line) => sum.plus(line.discountAmount), zero);
    if (items.length && gross.eq(capture.order.subtotalAmount) && discounts.eq(capture.order.discountAmount) && shipTax.gte(0)
      && (!capture.order.taxInclusive || shipTax.lte(capture.order.shippingAmount))
      && gross.minus(discounts).plus(capture.order.shippingAmount).plus(capture.order.taxInclusive ? 0 : capture.order.taxAmount).eq(capture.order.totalAmount)) {
      component('SHIPPING', capture.order.shippingAmount.minus(capture.order.taxInclusive ? shipTax : 0));
      component('SHIPPING_TAX', shipTax);
    }
  }
  const existing = await tx.refundAllocation.groupBy({ by: ['componentKey', 'kind', 'fulfillmentUnitId', 'orderItemId'], where: {
    orderId: capture.orderId, refund: { paymentLedgerId: capture.id, status: { in: ['PENDING', 'COMPLETED'] },
      ...(excludeRefundId ? { id: { not: excludeRefundId } } : {}) },
  }, _sum: { amount: true, quantity: true } });
  let exposure = zero;
  const used = new Map<string, Prisma.Decimal>();
  for (const row of existing) {
    const key = row.kind === 'ORDER_TAX' && components.has('SHIPPING_TAX') ? 'SHIPPING_TAX' : row.componentKey;
    if (!components.has(key)) exposure = exposure.plus(row._sum.amount ?? 0);
    else used.set(key, (used.get(key) ?? zero).plus(row._sum.amount ?? 0));
  }
  const pools = new Map([...components].map(([key, { quantityLimit, ...row }]) => [key, {
    row: { ...row, amount: Prisma.Decimal.max(zero, row.amount.minus(used.get(key) ?? 0).minus(exposure)) }, quantityLimit,
  }]));
  if (mode === 'FULL') {
    const allocations: RefundComponent[] = [];
    let remaining = amount;
    for (const { row } of pools.values()) {
      const value = Prisma.Decimal.min(remaining, row.amount);
      if (value.gt(0)) allocations.push({ ...row, amount: value });
      remaining = remaining.minus(value);
    }
    if (remaining.gt(0)) allocations.push(unallocated(remaining));
    return { allocations, basis: { unallocatedEvidenceMinor: minor(exposure, capture.currency), unassignedMinor: minor(remaining, capture.currency) } };
  }
  const keys = new Set<string>();
  const allocations = requested!.map(row => {
    if (!row || !['ITEM_MERCHANDISE', 'ITEM_TAX', 'SHIPPING', 'SHIPPING_TAX'].includes(row.kind)) throw new ApiError('VALIDATION_ERROR');
    const key = [row.kind, row.orderItemId, row.unitId && 'unit', row.unitId].filter(Boolean).join(':');
    const pool = pools.get(key);
    if (!pool || keys.has(key)) throw new ApiError('VALIDATION_ERROR');
    keys.add(key);
    const value = refundAmount(row.amount, capture.currency);
    if (value.gt(pool.row.amount)) throw new ApiError('PAYMENT_IDEMPOTENCY_CONFLICT');
    if (row.quantity !== undefined) {
      const usedQuantity = existing.filter(item => row.unitId ? item.fulfillmentUnitId === row.unitId : item.orderItemId === row.orderItemId)
        .reduce((sum, item) => sum + (item._sum.quantity ?? 0), 0);
      if (!pool.quantityLimit || !Number.isSafeInteger(row.quantity) || row.quantity <= 0 || row.quantity + usedQuantity > pool.quantityLimit) throw new ApiError('VALIDATION_ERROR');
    }
    return { ...pool.row, amount: value, quantity: row.quantity };
  });
  if (!allocations.reduce((sum, row) => sum.plus(row.amount), zero).eq(amount)) throw new ApiError('VALIDATION_ERROR');
  return { allocations, basis: undefined };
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
  if (refund.purpose === 'ORDER_REFUND') {
    const allocations = rows.flatMap<EventPayload<'order.refund_allocated'>['allocations'][number]>(row => {
      const amountMinor = minor(row.amount, refund.currency);
      if (row.kind === 'SHIPPING' || row.kind === 'SHIPPING_TAX') return [{ kind: row.kind, amountMinor }];
      if ((row.kind === 'ITEM_MERCHANDISE' || row.kind === 'ITEM_TAX') && row.fulfillmentUnitId && row.orderItemId) {
        return [{ kind: row.kind, amountMinor, unitId: row.fulfillmentUnitId, orderItemId: row.orderItemId }];
      }
      return [];
    });
    const classified = allocations.reduce((sum, item) => sum + BigInt(item.amountMinor), 0n);
    await emitEvent(tx, 'order.refund_allocated', 1, capture.orderId, { orderId: capture.orderId, refundId: refund.id,
      captureId: capture.id, currency: refund.currency, allocations,
      unallocatedMinor: String(BigInt(minor(refund.amount, refund.currency)) - classified) });
  }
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
    if ((input.currency !== undefined && input.currency !== capture.currency) || Boolean(input.requireUnapplied) !== capture.refundRequired) throw new ApiError('VALIDATION_ERROR');
    const mode = capture.refundRequired ? null : input.mode ?? (input.amount === undefined ? 'FULL' : 'PARTIAL');
    const namespace = input.referenceNamespace ?? `CAPTURE:${capture.id}`;
    const fingerprint = refundFingerprint('OFFLINE_RECORDED', input.captureId, mode, input.amount ?? null, capture.currency, namespace, reference, input.reason ?? null, canonicalRefundAllocations(input.allocations));
    const replay = await findRefundReplay(tx, input, fingerprint, historical =>
      historical.origin === 'OFFLINE_RECORDED' && historical.reference === reference && (input.amount === undefined || minor(historical.amount, capture.currency) === input.amount)
      && (!input.allocations?.length) && (!input.referenceNamespace || historical.manualReferenceNamespace === namespace) && (historical.reason ?? null) === (input.reason ?? null));
    if (replay) return { refund: replay, replayed: true };
    await assertNoUnreconciledRefundExposure(tx, capture);
    const { available } = await captureRefundBalance(tx, capture);
    const amount = mode === 'FULL' || input.amount === undefined ? available : refundAmount(input.amount, capture.currency);
    assertRefundAvailable(amount, available);
    const { allocations, basis } = await refundAllocations(tx, capture, amount, mode, input.allocations);
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('jiffoo-refund-reference'), hashtext(${JSON.stringify([namespace, reference])}))`;
    if (await tx.refund.findUnique({ where: { manualReferenceNamespace_reference: { manualReferenceNamespace: namespace, reference } } })) {
      throw new ApiError('PAYMENT_IDEMPOTENCY_CONFLICT');
    }
    const refund = await tx.refund.create({ data: {
      paymentId: capture.paymentId, paymentLedgerId: capture.id, orderId: capture.orderId, amount, currency: capture.currency,
      origin: 'OFFLINE_RECORDED', purpose: capture.refundRequired ? 'EXCESS_CAPTURE' : 'ORDER_REFUND', mode,
      status: 'COMPLETED', completedAt: new Date(), provider: capture.payment.paymentMethod,
      idempotencyKey: refundRequestKey(input.idempotencyKey), requestFingerprint: fingerprint, reference, manualReferenceNamespace: namespace,
      reason: input.reason, metadata: { actorId: input.actorId, actorType: 'admin', refundRequiredResolution: capture.refundRequired, ...(basis ? { allocationBasis: basis } : {}) },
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
    purpose: refund.purpose, mode: refund.mode,
    reference: refund.reference, providerRefundId: refund.providerRefundId, completedAt: refund.completedAt?.toISOString() ?? null };
}

export async function listOrderRefunds(orderId: string) {
  if (!await readPaymentOrderCustomer(prisma, orderId)) throw new ApiError('NOT_FOUND');
  return prisma.$transaction(async tx => {
    const captures = await tx.paymentLedger.findMany({ where: { orderId, eventType: 'SUCCEEDED' }, include: { refunds: {
      include: { providerRequest: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    return { captures: captures.map(capture => {
      const completed = capture.refunds.filter(refund => refund.status === 'COMPLETED').reduce((sum, refund) => sum.plus(refund.amount), new Prisma.Decimal(0));
      const pending = capture.refunds.filter(refund => refund.status === 'PENDING').reduce((sum, refund) => sum.plus(refund.amount), new Prisma.Decimal(0));
      return { captureId: capture.id, paymentId: capture.paymentId, currency: capture.currency, refundRequired: capture.refundRequired,
        capturedAmount: minor(capture.amount, capture.currency), refundedAmount: minor(completed, capture.currency),
        pendingRefundAmount: minor(pending, capture.currency), remainingRefundableAmount: minor(Prisma.Decimal.max(0, capture.amount.minus(completed).minus(pending)), capture.currency),
        refunds: capture.refunds.map(refund => ({ ...refundDto(refund), providerRequestId: refund.providerRequest?.id ?? null,
          providerRequestStatus: refund.providerRequest?.status ?? null })) };
    }) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
}
