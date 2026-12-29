import { randomUUID } from 'node:crypto';
import { Prisma, type Payment } from '@prisma/client';
import { PLUGIN_CONTRACT_VERSIONS, type OrderPaymentChannels, type PaymentFact, type PaymentV2Output } from '@jiffoo/shared';
import { prisma } from '@/config/database';
import { ApiError, type ErrorCode } from '@/utils/api-errors';
import { callContract } from '@/core/extensions/runtime/plugin-runtime';
import { redactPluginFailure } from '@/core/extensions/runtime/failure';
import { emitEvent, type EventTransaction } from '@/infra/events/emit';
import { paymentOrderRejection, readOwnedPaymentOrder, readPayableOrder, readPaymentOrderCurrency, recordPaymentAttempt } from '@/core/order/payment-boundary';
import { lockOrder, lockPayment } from '@/core/shared/locks';
import { paymentNow, PAYMENT_SESSION_LIFETIME_MS } from './clock';
import { decimalToMinor } from '@/core/shared/money';
import { observePaymentReservationForTest } from './session-test-control';
import { bindPaymentProviderAccount, describePaymentProviderAccount } from './provider-account';
import { assertOrderPaymentAccount, frozenOrderPaymentMethods } from './order-account-policy';
import { getDefaultInstance } from '@/core/extensions/registry';
import { observePaymentFact } from './observations';
import { paymentAttemptStatusSets, writePaymentAudit } from './service';
import { CacheService } from '@/core/cache/service';
import { LoggerService } from '@/core/logger/unified-logger';
import { phase4Core } from '@/core/shared/phase4-boundaries';
import { queryPaymentByRequestKey } from './reconciliation';
import type { GuestAccess, Phase4CoreCapabilities } from '@/phase4-core-capabilities';

type SessionInput = { orderId: string; userId: string | null; email: string; guestAccess?: GuestAccess; pluginSlug: string; idempotencyKey?: string; returnUrl: string; cancelUrl: string };
type PaymentBuyerInput = Pick<SessionInput, 'orderId' | 'userId' | 'email' | 'guestAccess'>;

async function authorizeSessionBuyer(tx: Parameters<Phase4CoreCapabilities['requireGuestOrderAccess']>[0], input: Pick<SessionInput, 'orderId' | 'userId' | 'email' | 'guestAccess'>) {
  if (input.userId) return { id: input.userId, email: input.email };
  if (!input.guestAccess) throw new ApiError('UNAUTHORIZED');
  const order = await phase4Core().requireGuestOrderAccess(tx, input.orderId, input.guestAccess);
  return { id: `guest:${order.guestPrincipalId}`, email: order.customerEmail };
}

/**
 * The payment status to API error table.
 *
 * The table is built inside a function so the module keeps no container at
 * module scope. It is exhaustive over the payment attempt statuses: a new
 * payment state has to be mapped here, so that a new error bearing status
 * cannot silently fall through to the missing session field check of
 * `response`. A status that is mapped to no error code falls through to that
 * check, as it does today.
 */
function paymentStatusErrorCodes(): Record<Payment['status'], ErrorCode | null> {
  return {
    UNKNOWN: 'PAYMENT_OUTCOME_UNKNOWN',
    REQUIRES_REVIEW: 'PAYMENT_REQUIRES_REVIEW',
    CREATING: null,
    PENDING: null,
    SUCCEEDED: null,
    FAILED: 'PAYMENT_IDEMPOTENCY_CONFLICT',
    CANCELLED: 'ORDER_NOT_PAYABLE',
    EXPIRED: 'PAYMENT_IDEMPOTENCY_CONFLICT',
  };
}

function response(payment: Payment) {
  const statusError = paymentStatusErrorCodes()[payment.status];
  if (statusError) throw new ApiError(statusError);
  if (!payment.sessionId || !payment.actionJson || !payment.expiresAt) throw new ApiError('PAYMENT_ATTEMPT_OPEN');
  const action = payment.actionJson as NonNullable<PaymentV2Output<'createSession'>['action']>;
  return { paymentId: payment.id, sessionId: payment.sessionId, url: payment.sessionUrl || undefined, action, expiresAt: payment.expiresAt.toISOString() };
}
/**
 * The payload of the order confirmation event of a created payment session.
 *
 * The event carries the order and the instructions of the confirmation. The
 * recipient and the order number are resolved by the subscriber through the
 * order projection, so the event stays free of the fields an order written
 * directly into the database may not have.
 */
function orderConfirmationEvent(confirmation: { orderId: string; instructions: string }) {
  return {
    id: confirmation.orderId, orderId: confirmation.orderId, instructions: confirmation.instructions,
  };
}

/**
 * Write the missing order confirmation event of a committed session.
 *
 * A session that was committed without its confirmation event - a session of
 * an older release, or a write that failed between the session and its event -
 * has no confirmation for the customer. The replay of the session writes the
 * missing event, so the subscriber delivers the confirmation. The event
 * carries no dedup key: a second payable session of the same order writes a
 * second event, and the notification of the subscriber is deduplicated by its
 * own key.
 */
async function repairOrderConfirmationEvent(tx: EventTransaction, input: { orderId: string; payment: Payment; userId: string | null }) {
  if (!input.payment.sessionId || !input.payment.actionJson) return;
  const recorded = await tx.eventRecord.findFirst({ where: { type: 'order.confirmed', aggregateId: input.orderId } });
  if (recorded) return;
  const action = input.payment.actionJson as NonNullable<PaymentV2Output<'createSession'>['action']>;
  await emitEvent(tx, 'order.confirmed', 1, input.orderId, orderConfirmationEvent({
    orderId: input.orderId, instructions: action?.type === 'instructions' ? action.text : '',
  }), { actorId: input.userId ?? undefined });
}

/**
 * The failure codes of a contract call that are raised before the request
 * leaves the Core.
 *
 * A call that fails with one of these codes never reached the provider: the
 * plugin is missing, disabled, paused for maintenance, not signed, its package
 * is not available, or its circuit breaker is open. Every other failure may
 * have reached the provider, so the outcome of the session stays unknown.
 */
const failureCodesBeforeDispatch = new Set<ErrorCode>([
  'PLUGIN_NOT_FOUND', 'PLUGIN_DISABLED', 'PLUGIN_MAINTENANCE', 'PLUGIN_CIRCUIT_OPEN',
  'PLUGIN_REINSTALL_REQUIRED', 'PLUGIN_TEST_SIGNING_DISABLED',
  'PLUGIN_PACKAGE_UNAVAILABLE', 'PLUGIN_PACKAGE_MATERIALIZATION_TIMEOUT', 'PLUGIN_PACKAGE_CORRUPT',
]);

/**
 * Describe a failed session creation.
 *
 * The code of the failure, the dispatch and the sanitized message are the
 * record of the failure. The message is redacted against the configuration of
 * the plugin, so a secret of the plugin never reaches the log or the audit.
 */
async function describeSessionCreationFailure(slug: string, error: unknown): Promise<{
  code: ErrorCode; dispatch: 'not_sent' | 'outcome_unknown'; message: string;
}> {
  const code = error instanceof ApiError ? error.code : 'CONTRACT_CALL_FAILED';
  const message = await redactPluginFailure(slug, error);
  return { code, dispatch: failureCodesBeforeDispatch.has(code) ? 'not_sent' : 'outcome_unknown', message };
}

/**
 * The bounds of the transaction that applies the fact of the provider and
 * writes the confirmation event.
 *
 * The transaction resolves the installation of the provider, locks the order
 * and the payment, writes the observation, the payment state and the event of
 * the confirmation. The bounds are the ones the payment observation uses for
 * the same reason.
 */
const PAYMENT_SESSION_TRANSACTION_MAX_WAIT_MS = 10_000;
const PAYMENT_SESSION_TRANSACTION_TIMEOUT_MS = 30_000;

async function reconcilePreviousAttempt(input: Pick<SessionInput, 'orderId' | 'userId' | 'email' | 'guestAccess'>) {
  await authorizeSessionBuyer(prisma, input);
  const order = await readPaymentOrderCurrency(prisma, input.orderId, input.userId);
  if (order?.advancedOrderVersion !== 1) return;
  const previous = await prisma.payment.findFirst({ where: { orderId: input.orderId }, orderBy: { attemptNumber: 'desc' } });
  if (!previous || previous.claimToken) return;
  const now = await paymentNow(prisma);
  if (previous.status !== 'UNKNOWN' && !(previous.status === 'PENDING' && previous.expiresAt && previous.expiresAt <= now)) return;
  // No order lock is held while reading from the original provider.
  try { await queryPaymentByRequestKey(previous.id); }
  catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // Reservation below re-reads under the order lock and refuses an unresolved previous attempt.
  }
}

function newAttemptRejection(previous: Payment): ErrorCode | null {
  const sets = paymentAttemptStatusSets();
  const previousError = sets.previousAttemptErrorCodes[previous.status];
  if (previousError) return previousError;
  if (previous.status === 'SUCCEEDED') return 'ORDER_ALREADY_PAID';
  const adminClosed = sets.adminClosedStatuses.includes(previous.status) && previous.reviewResolution === 'NOT_CHARGED';
  if ((!previous.closureObservationId || !previous.closedAt) && !adminClosed) return 'PAYMENT_SESSION_STILL_CHARGEABLE';
  return sets.closedPreviousAttemptErrorCodes[previous.status];
}

function validateRestoredSession(payment: Payment) {
  const restored = response(payment);
  if (restored.action.type === 'redirect') {
    let url: URL;
    try { url = new URL(restored.action.url); } catch { throw new ApiError('PAYMENT_REQUIRES_REVIEW'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new ApiError('PAYMENT_REQUIRES_REVIEW');
  } else if (restored.action.type !== 'instructions' || typeof restored.action.text !== 'string' || !restored.action.text.trim()) {
    throw new ApiError('PAYMENT_REQUIRES_REVIEW');
  }
  return restored;
}

export async function readOrderChannelPolicy(input: PaymentBuyerInput) {
  return prisma.$transaction(async tx => {
    await authorizeSessionBuyer(tx, input);
    const order = await readOwnedPaymentOrder(tx, input.orderId, input.userId);
    return { advanced: order.advancedOrderVersion === 1, methods: frozenOrderPaymentMethods(order) };
  }, { isolationLevel: 'RepeatableRead' });
}

export async function readOrderPaymentChannels(input: PaymentBuyerInput): Promise<OrderPaymentChannels> {
  const { order, previous, now, account } = await prisma.$transaction(async tx => {
    await authorizeSessionBuyer(tx, input);
    const order = await readOwnedPaymentOrder(tx, input.orderId, input.userId);
    const previous = await tx.payment.findFirst({ where: { orderId: order.id }, orderBy: { attemptNumber: 'desc' } });
    const account = previous && (order.checkoutQuoteId || order.classification === 'TEST')
      ? await tx.paymentProviderAccount.findUnique({ where: { providerKey: previous.providerKey } }) : null;
    return { order, previous, account, now: await paymentNow(tx) };
  }, { isolationLevel: 'RepeatableRead' });
  const orderReason = paymentOrderRejection(order, now);
  const startReason = orderReason ?? (previous ? newAttemptRejection(previous) : null);
  const sessionStatus = !previous?.sessionId ? 'NONE' : !previous.expiresAt || previous.expiresAt <= now ? 'EXPIRED'
    : previous.status !== 'PENDING' || !previous.actionJson || orderReason ? 'UNAVAILABLE' : 'AVAILABLE';
  let recovery: OrderPaymentChannels['recovery'] = { status: 'BLOCKED', reason: orderReason ?? 'ORDER_NOT_PAYABLE' };
  if (!orderReason && previous) {
    if (sessionStatus === 'AVAILABLE') {
      try {
        if (order.advancedOrderVersion !== 1 && previous.paymentMethod !== order.paymentMethod) throw new ApiError('PAYMENT_METHOD_MISMATCH');
        if (order.checkoutQuoteId || order.classification === 'TEST') {
          if (!account) throw new ApiError('PAYMENT_REQUIRES_REVIEW');
          assertOrderPaymentAccount(order, { ...account, environment: account.environment as 'test' | 'live' }, previous.paymentMethod);
        }
        validateRestoredSession(previous);
        recovery = { status: 'AVAILABLE', reason: null };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        recovery = { status: 'BLOCKED', reason: error.code };
      }
    } else if (order.advancedOrderVersion === 1 && !previous.claimToken && (previous.status === 'UNKNOWN' ||
      (previous.status === 'PENDING' && previous.expiresAt && previous.expiresAt <= now))) {
      recovery = { status: 'QUERY_REQUIRED', reason: newAttemptRejection(previous) };
    } else {
      recovery = { status: 'BLOCKED', reason: newAttemptRejection(previous) ?? 'ORDER_NOT_PAYABLE' };
    }
  }
  const channels = await Promise.all(frozenOrderPaymentMethods(order).map(async pluginSlug => {
    let displayName = pluginSlug;
    let reason = startReason;
    if (!reason) {
      try {
        const installation = await getDefaultInstance(pluginSlug);
        if (!installation?.enabled || installation.deletedAt || installation.taskDependencyUnavailable) throw new ApiError('PLUGIN_DISABLED');
        const description = await describePaymentProviderAccount(pluginSlug, order.currency);
        displayName = description.displayName;
        assertOrderPaymentAccount(order, description.account, pluginSlug);
        if (!description.supportedCurrencies.includes(order.currency)) throw new ApiError('PAYMENT_METHOD_MISMATCH');
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        reason = error.code;
      }
    }
    return { pluginSlug, displayName, eligible: reason === null, reason };
  }));
  return { orderId: order.id, currency: order.currency, deadline: order.unpaidExpiresAt?.toISOString() ?? null, channels, recovery,
    latestAttempt: previous ? { paymentId: previous.id, pluginSlug: previous.paymentMethod, attemptNumber: previous.attemptNumber,
      status: previous.status, expiresAt: previous.expiresAt?.toISOString() ?? null,
      sessionStatus: sessionStatus === 'AVAILABLE' && recovery.status !== 'AVAILABLE' ? 'UNAVAILABLE' : sessionStatus } : null };
}

export async function resumePaymentSession(input: Omit<SessionInput, 'pluginSlug' | 'idempotencyKey'> & { existingOnly?: boolean }) {
  await reconcilePreviousAttempt(input);
  const selection = await prisma.$transaction(async tx => {
    await lockOrder(tx, input.orderId);
    await authorizeSessionBuyer(tx, input);
    const order = await readPayableOrder(tx, input.orderId, input.userId);
    const now = await paymentNow(tx);
    if (order.advancedOrderVersion === 1 && order.unpaidExpiresAt && order.unpaidExpiresAt <= now) throw new ApiError('ORDER_NOT_PAYABLE');
    const previous = await tx.payment.findFirst({ where: { orderId: order.id }, orderBy: { attemptNumber: 'desc' } });
    if (previous) {
      if (order.advancedOrderVersion !== 1 && previous.paymentMethod !== order.paymentMethod) throw new ApiError('PAYMENT_METHOD_MISMATCH');
      const error = paymentAttemptStatusSets().previousAttemptErrorCodes[previous.status];
      if (error) throw new ApiError(error);
      if (previous.status === 'PENDING') {
        if (order.checkoutQuoteId || order.classification === 'TEST') {
          const account = await tx.paymentProviderAccount.findUniqueOrThrow({ where: { providerKey: previous.providerKey } });
          assertOrderPaymentAccount(order, { ...account, environment: account.environment as 'test' | 'live' }, previous.paymentMethod);
        }
        if (!previous.expiresAt || previous.expiresAt <= await paymentNow(tx)) throw new ApiError('PAYMENT_SESSION_STILL_CHARGEABLE');
        return { restored: validateRestoredSession(previous) };
      }
      if (previous.status === 'SUCCEEDED') throw new ApiError('ORDER_ALREADY_PAID');
      const adminClosed = paymentAttemptStatusSets().adminClosedStatuses.includes(previous.status) && previous.reviewResolution === 'NOT_CHARGED';
      if ((!previous.closureObservationId || !previous.closedAt) && !adminClosed) throw new ApiError('PAYMENT_SESSION_STILL_CHARGEABLE');
    }
    if (input.existingOnly) throw new ApiError('ORDER_NOT_PAYABLE');
    return { pluginSlug: order.paymentMethod, idempotencyKey: `resume:${order.id}:${order.paymentAttempts + 1}` };
  });
  if ('restored' in selection) return selection.restored;
  if (!selection.pluginSlug) throw new ApiError('ORDER_NOT_PAYABLE');
  return createPaymentSession({ ...input, pluginSlug: selection.pluginSlug, idempotencyKey: selection.idempotencyKey });
}

export async function createPaymentSession(input: SessionInput) {
  await authorizeSessionBuyer(prisma, input);
  const orderIdentity = await readPaymentOrderCurrency(prisma, input.orderId, input.userId);
  if (!orderIdentity) throw new ApiError('NOT_FOUND');
  if (orderIdentity.advancedOrderVersion === 1) await reconcilePreviousAttempt(input);
  const { account } = await bindPaymentProviderAccount(input.pluginSlug, orderIdentity.currency, account => assertOrderPaymentAccount(orderIdentity, account, input.pluginSlug));
  const accountIdentity = { namespace: account.namespace, merchantAccount: account.merchantAccount, environment: account.environment as 'live' | 'test' };
  assertOrderPaymentAccount(orderIdentity, accountIdentity, input.pluginSlug);
  const requestKey = input.idempotencyKey?.trim() || randomUUID();
  const reservation = await prisma.$transaction(async tx => {
    await lockOrder(tx, input.orderId);
    const customer = await authorizeSessionBuyer(tx, input);
    const order = await readPayableOrder(tx, input.orderId, input.userId);
    if (order.advancedOrderVersion !== 1 && order.paymentMethod !== input.pluginSlug) throw new ApiError('PAYMENT_METHOD_MISMATCH');
    assertOrderPaymentAccount(order, accountIdentity, input.pluginSlug);
    const now = await paymentNow(tx);
    const orderDeadline = order.advancedOrderVersion === 1 ? order.unpaidExpiresAt?.getTime() : undefined;
    if (orderDeadline !== undefined && orderDeadline <= now.getTime()) throw new ApiError('ORDER_NOT_PAYABLE');
    const existing = await tx.payment.findUnique({ where: { idempotencyKey: requestKey } });
    if (existing) {
      if (existing.orderId !== order.id || existing.paymentMethod !== input.pluginSlug || existing.providerKey !== account.providerKey) throw new ApiError('PAYMENT_IDEMPOTENCY_CONFLICT');
      const replayError = paymentAttemptStatusSets().replayErrorCodes[existing.status];
      if (replayError) throw new ApiError(replayError);
      if (order.advancedOrderVersion === 1 && existing.status === 'PENDING' && (!existing.expiresAt || existing.expiresAt <= now)) {
        throw new ApiError('PAYMENT_SESSION_STILL_CHARGEABLE');
      }
      // A committed session without its confirmation event is repaired by the
      // replay, so the customer receives the confirmation of the session.
      await repairOrderConfirmationEvent(tx, { orderId: order.id, payment: existing, userId: input.userId });
      return { payment: existing, order, customer, owner: false };
    }
    const previous = await tx.payment.findFirst({ where: { orderId: order.id }, orderBy: { attemptNumber: 'desc' } });
    if (previous) {
      const reason = newAttemptRejection(previous);
      if (reason) throw new ApiError(reason);
    }
    const attemptNumber = order.paymentAttempts + 1;
    const payment = await tx.payment.create({ data: {
      orderId: order.id, attemptNumber, paymentMethod: input.pluginSlug, providerKey: account.providerKey, amount: order.totalAmount, currency: order.currency,
      status: 'CREATING', idempotencyKey: requestKey, createdAt: now, nextReconcileAt: new Date(now.getTime() + 60_000),
      expiresAt: new Date(Math.min(now.getTime() + PAYMENT_SESSION_LIFETIME_MS, orderDeadline ?? Infinity)),
    } });
    await tx.paymentLedger.create({ data: { paymentId: payment.id, orderId: order.id, eventType: 'CREATED', amount: payment.amount, currency: payment.currency, provider: payment.paymentMethod, idempotencyKey: requestKey, createdAt: now } });
    await recordPaymentAttempt(tx, { orderId: order.id, attemptNumber, at: now, method: input.pluginSlug });
    return { payment, order, customer, owner: true };
  });
  if (!reservation.owner) return response(reservation.payment);
  await observePaymentReservationForTest(reservation.payment.id);
  let fact: PaymentFact;
  try {
    fact = await callContract(input.pluginSlug, 'payment', PLUGIN_CONTRACT_VERSIONS.payment, 'createSession', {
      orderId: reservation.order.id, amountMinor: decimalToMinor(reservation.payment.amount.toString(), reservation.payment.currency), currency: reservation.payment.currency,
      account: accountIdentity, customer: reservation.customer, returnUrl: input.returnUrl, cancelUrl: input.cancelUrl, idempotencyKey: requestKey,
    }) as PaymentFact;
  } catch (error) {
    // The failure of the contract call is recorded, not swallowed: the code,
    // the dispatch and the sanitized message are written to the audit trail
    // and to the structured log, next to the state of the payment.
    const failure = await describeSessionCreationFailure(input.pluginSlug, error);
    await prisma.$transaction(async tx => {
      await lockOrder(tx, input.orderId); await lockPayment(tx, reservation.payment.id);
      await tx.payment.updateMany({ where: { id: reservation.payment.id, status: 'CREATING' }, data: {
        status: 'UNKNOWN',
        // A request that never left the Core has no outcome to wait for; a
        // request that may have reached the provider has an unknown outcome.
        failureReason: failure.dispatch === 'not_sent' ? 'creation_not_sent' : 'creation_outcome_unknown',
        claimToken: null, claimedBy: null, leaseUntil: null,
      } });
      await writePaymentAudit(tx, {
        actorId: input.pluginSlug, action: 'PAYMENT_SESSION_CREATION_FAILED',
        targetType: 'payment', targetId: reservation.payment.id,
        summary: { pluginSlug: input.pluginSlug, errorCode: failure.code, dispatch: failure.dispatch, message: failure.message },
      });
    });
    LoggerService.logPayment('payment-session-creation-failed', input.orderId, undefined, {
      pluginSlug: input.pluginSlug, paymentId: reservation.payment.id, errorCode: failure.code, dispatch: failure.dispatch, message: failure.message,
    });
    throw new ApiError('PAYMENT_OUTCOME_UNKNOWN');
  }
  // The fact of the provider and the confirmation event are applied in one
  // transaction: a committed session always has its event, and a transaction
  // that fails leaves neither the session nor the event behind.
  let factApplied = false;
  const payment = await prisma.$transaction(async tx => {
    await lockOrder(tx, input.orderId); await lockPayment(tx, reservation.payment.id);
    factApplied = await observePaymentFact(input.pluginSlug, fact, 'creation', undefined, reservation.payment.id, tx);
    const current = await tx.payment.findUniqueOrThrow({ where: { id: reservation.payment.id } });
    if (current.status === 'CREATING') {
      return tx.payment.update({ where: { id: current.id }, data: { status: 'REQUIRES_REVIEW', failureReason: 'creation_fact_mismatch' } });
    }
    // The order confirmation notification is a side effect of the session: the
    // event is written inside this transaction, so the event and the payment
    // state stay atomic, and the core subscriber writes the notification row
    // after the commit. A failing notification can therefore never roll back
    // the payment session. The recipient and the order number are resolved by
    // the subscriber through the order projection, so the event carries the
    // order and the instructions only.
    if (current.sessionId && current.actionJson) await emitEvent(tx, 'order.confirmed', 1, input.orderId,
      orderConfirmationEvent({
        orderId: input.orderId,
        instructions: fact.action?.type === 'instructions' ? fact.action.text : '',
      }), { actorId: input.userId ?? undefined });
    return current;
  }, { maxWait: PAYMENT_SESSION_TRANSACTION_MAX_WAIT_MS, timeout: PAYMENT_SESSION_TRANSACTION_TIMEOUT_MS });
  // The transaction of the caller owns the bump of the cached order version:
  // the observation does not bump it while it runs inside a transaction of the
  // caller. The context names the order of the bump, so a lost bump can be
  // traced back to the session that needed it.
  if (factApplied) await CacheService.incrementOrderVersion({ scope: 'payment.session', reference: input.orderId });
  return response(payment);
}
