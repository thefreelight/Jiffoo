import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { prisma } from '@/config/database';
import * as pluginRuntime from '@/core/extensions/runtime/plugin-runtime';
import * as observations from '@/core/payment/observations';
import { reconcilePendingPayments } from '@/core/payment/reconciliation';
import { createTestOrder } from '../helpers/fixtures';
import { createTestUser, deleteTestUser } from '../helpers/auth';
import { recordReconciliationQueue } from '../helpers/queue-evidence';

const failingSlug = `reconcile-failing-${randomUUID().slice(0, 8)}`;
const workingSlug = `reconcile-working-${randomUUID().slice(0, 8)}`;

afterEach(() => { vi.restoreAllMocks(); });

describe('the scheduling of a payment reconciliation round', () => {
  it('a failed round backs off with the jittered interval and a successful round keeps the minute cadence', async () => {
    const user = await createTestUser();
    // The payments table keeps one open payment per order, so the two rounds
    // of the test live on two orders.
    const failingOrder = await createTestOrder({ userId: user.id, total: 10 });
    const workingOrder = await createTestOrder({ userId: user.id, total: 10 });
    const laterOrder = await createTestOrder({ userId: user.id, total: 10 });
    const [fixtureClock] = await prisma.$queryRaw<Array<{ now: Date; created: Date; due: Date }>>`
      SELECT statement_timestamp() AS now, statement_timestamp() - interval '6 days' AS created,
             statement_timestamp() - interval '1 day' AS due
    `;
    const account = await prisma.paymentProviderAccount.create({ data: { namespace: 'fixture', merchantAccount: 'fixture', environment: 'test' } });
    // The failing payment carries two attempts, so the claim that follows makes
    // its third attempt and the backed off interval of that attempt is four
    // minutes.
    const failing = await prisma.payment.create({ data: {
      providerKey: account.providerKey, idempotencyKey: `idem-${randomUUID()}`, orderId: failingOrder.id, attemptNumber: 1,
      paymentMethod: failingSlug, amount: 10, sessionId: `session-${randomUUID()}`, status: 'PENDING', attempts: 2,
      createdAt: fixtureClock.created, nextReconcileAt: fixtureClock.due,
    } });
    const working = await prisma.payment.create({ data: {
      providerKey: account.providerKey, idempotencyKey: `idem-${randomUUID()}`, orderId: workingOrder.id, attemptNumber: 1,
      paymentMethod: workingSlug, amount: 10, sessionId: `session-${randomUUID()}`, status: 'PENDING', attempts: 0,
      createdAt: fixtureClock.created, nextReconcileAt: fixtureClock.due,
    } });
    const later = await prisma.payment.create({ data: {
      providerKey: account.providerKey, idempotencyKey: `idem-${randomUUID()}`, orderId: laterOrder.id, attemptNumber: 1,
      paymentMethod: workingSlug, amount: 10, sessionId: `session-${randomUUID()}`, status: 'PENDING',
      createdAt: fixtureClock.created, nextReconcileAt: fixtureClock.now,
    } });
    try {
      // The provider boundary is stubbed: the failing provider refuses the
      // query and the working provider answers that the payment is still open.
      const query = vi.spyOn(pluginRuntime, 'callContract').mockImplementation(async (...args: any[]) => {
        if (args[0] === failingSlug) throw new Error('The provider is unreachable');
        return { account: { namespace: 'fixture', merchantAccount: 'fixture', environment: 'test' },
          requestKey: 'request-key', sessionId: 'session-key', amountMinor: 1000, currency: 'USD',
          observedAt: new Date().toISOString(), status: 'pending', canStillBeCharged: true, requestClosed: false, captures: [] };
      });
      vi.spyOn(observations, 'observePaymentFact').mockResolvedValue(true);

      const databaseTime = async () => (await prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`)[0].now.getTime();
      const before = await databaseTime();
      const skipCounts = { lease_budget: 0, provider_disabled: 0, protection_unavailable: 0 };
      const result = await reconcilePendingPayments({ limit: 2, minAgeMinutes: 0, skipCounts });
      const after = await databaseTime();

      await recordReconciliationQueue(failing.id, working.id, { ...result, skipCounts });
      expect(result).toEqual({ scanned: 2, updated: 1, failed: 1, skipped: 0 });
      expect(query.mock.calls.map(call => call[0]).sort()).toEqual([failingSlug, workingSlug].sort());
      expect(await prisma.payment.findUniqueOrThrow({ where: { id: later.id } })).toMatchObject({
        status: 'PENDING', attempts: 0, nextReconcileAt: later.nextReconcileAt, leaseUntil: null,
      });

      // The failed round leaves the payment on the backed off interval of its
      // third attempt: four minutes plus a jitter of at most a fifth of it.
      const failedRow = await prisma.payment.findUniqueOrThrow({ where: { id: failing.id } });
      const failedDelay = failedRow.nextReconcileAt.getTime() - before;
      expect(failedDelay).toBeGreaterThanOrEqual(240_000 - 5_000);
      expect(failedDelay).toBeLessThanOrEqual(288_000 + 5_000);
      // The fixed cadence of one minute is not in force any more.
      expect(failedDelay).toBeGreaterThan(120_000);
      expect(failedRow.status).toBe('UNKNOWN');
      expect(failedRow.failureReason).toBe('request_query_unavailable');

      // The successful round keeps the business cadence of one minute.
      const workedRow = await prisma.payment.findUniqueOrThrow({ where: { id: working.id } });
      expect(workedRow.nextReconcileAt.getTime()).toBeGreaterThanOrEqual(before + 60_000 - 5_000);
      expect(workedRow.nextReconcileAt.getTime()).toBeLessThanOrEqual(after + 60_000 + 5_000);
      expect(workedRow.status).toBe('PENDING');
    } finally {
      await prisma.payment.deleteMany({ where: { id: { in: [failing.id, working.id, later.id] } } });
      await prisma.paymentProviderAccount.delete({ where: { providerKey: account.providerKey } });
      await prisma.order.deleteMany({ where: { id: { in: [failingOrder.id, workingOrder.id, laterOrder.id] } } });
      await deleteTestUser(user.id);
    }
  });
});
