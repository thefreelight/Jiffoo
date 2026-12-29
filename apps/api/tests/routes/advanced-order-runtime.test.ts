import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { orderPaymentChannels, unitExecutionHistory } from '@jiffoo/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/config/database';
import { assertCurrentDatabase } from '@/config/test-lane';
import { CheckoutService } from '@/core/checkout/service';
import { readAdvancedOrder } from '@/core/order/advanced-read';
import { OrderService } from '@/core/order/service';
import { allocateOrderShipment, dispatchUnitFulfillment, observeUnitFulfillment, readUnitExecutionHistory, recoverUnitFulfillment, startUnitFulfillment, transitionOrderShipment } from '@/core/order/fulfillment';
import { recordOfflineRefund } from '@/core/payment/refunds';
import { reconcileProviderRefundRequests } from '@/core/payment/refund-requests';
import { recordPaymentSucceeded } from '@/core/payment/reconciliation';
import { clearFulfillmentPolicies, registerFulfillmentPolicy } from '@/core/shared/fulfillment-policy';
import * as paymentProviders from '@/core/payment/provider-account';
import * as contractRuntime from '@/core/extensions/runtime/plugin-runtime';
import { createPaymentSession, resumePaymentSession } from '@/core/payment/session';
import { createTestApp } from '../helpers/create-test-app';
import { createAdminWithToken, createUserWithToken } from '../helpers/auth';
import { createTestProduct } from '../helpers/fixtures';
import { ApiError } from '@/utils/api-errors';
import { withCommerceTestClock } from '@/core/shared/commerce-clock';
import { env } from '@/config/env';

const paymentAccount = { namespace: 'advanced-runtime-test', merchantAccount: 'fixture', environment: 'test' } as const;
const { orderPaymentChannelCases, shippingRefundBalance } = JSON.parse(readFileSync(new URL('../../../../packages/shared/contracts/advanced-order.fixtures.json', import.meta.url), 'utf8'));
const address = { type: 'INLINE', address: {
  firstName: 'Test', lastName: 'Buyer', phone: '+1-555-0133', addressLine1: '1 Test Lane',
  city: 'Toronto', state: 'ON', postalCode: 'M5V 2T6', country: 'CA',
} };

describe('advanced purchase on the certified database', () => {
  let app: FastifyInstance;
  let validated = false;
  beforeAll(async () => {
    const [identity] = await prisma.$queryRaw<Array<{ name: string; system: string }>>`
      SELECT current_database() AS name, system_identifier::text AS system FROM pg_control_system()`;
    assertCurrentDatabase(identity?.name);
    if (process.env.VERIFY_POSTGRES_SYSTEM_ID && identity?.system !== process.env.VERIFY_POSTGRES_SYSTEM_ID) throw new Error('This fixture requires the pinned verification cluster');
    validated = true;
    app = await createTestApp();
  });
  afterAll(async () => {
    await app?.close();
    if (!validated) return;
    const [identity] = await prisma.$queryRaw<Array<{ name: string; system: string }>>`
      SELECT current_database() AS name, system_identifier::text AS system FROM pg_control_system()`;
    assertCurrentDatabase(identity?.name);
    if (process.env.VERIFY_POSTGRES_SYSTEM_ID && identity?.system !== process.env.VERIFY_POSTGRES_SYSTEM_ID) throw new Error('Refusing commerce fixture cleanup on an unpinned cluster');
    await prisma.$executeRaw`TRUNCATE TABLE public.orders CASCADE`;
    clearFulfillmentPolicies();
    vi.restoreAllMocks();
  });

  it('confirms a zero-value order once, creates exactly N units, and does not fabricate a capture', async () => {
    vi.spyOn(CheckoutService, 'priceOrder').mockResolvedValue({
      paymentAccount, paymentAccounts: [{ method: 'fixture', account: paymentAccount }],
      shipping: { id: 'free', providerSlug: 'fixture', label: 'Free', amountMinor: 0 }, unpaidTimeoutMinutes: 30,
      tax: { totalTaxMinor: 0, shippingTaxMinor: 0, pricesIncludeTax: false, lines: [{ lineId: '0', taxMinor: 0 }] },
    });
    const buyer = await createUserWithToken();
    const product = await createTestProduct({ name: 'Free unit fixture', stock: 5, price: 0 });
    const auth = { authorization: `Bearer ${buyer.token}` };
    const quote = await app.inject({ method: 'POST', url: '/api/v1/checkout/quotes', headers: auth, payload: {
      shippingAddress: address, shippingOptionId: 'fixture:free', paymentMethod: 'fixture',
      source: { type: 'ITEMS', items: [{ productId: product.id, variantId: product.variants[0]!.id, quantity: 3 }] },
    } });
    expect(quote.statusCode, quote.body).toBe(201);
    const { quoteId, confirmationDigest } = quote.json().data;
    const key = randomUUID();
    const confirmations = await Promise.all([1, 2].map(() => app.inject({
      method: 'POST', url: '/api/v1/checkout/confirm', headers: { ...auth, 'idempotency-key': key }, payload: { quoteId, confirmationDigest },
    })));
    expect(confirmations.map(result => result.statusCode).sort(), confirmations.map(result => result.body).join('\n')).toEqual([200, 201]);
    const id = confirmations[0]!.json().data.order.id;
    const advanced = await readAdvancedOrder(id);
    expect(advanced.dimensions.payment.status).toBe('NOT_REQUIRED');
    expect(advanced.units.map(unit => unit.ordinal)).toEqual([1, 2, 3]);
    expect(advanced.units.every(unit => unit.status === 'READY')).toBe(true);
    expect(await prisma.paymentLedger.count({ where: { orderId: id } })).toBe(0);
    expect(await prisma.eventRecord.count({ where: { aggregateId: id, type: 'order.funding_ready' } })).toBe(1);
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: product.variants[0]!.id } })).stock).toBe(2);

    const unit = advanced.units[0]!;
    const outcomes = await Promise.allSettled([
      allocateOrderShipment(id, [unit.unitId], randomUUID()), allocateOrderShipment(id, [unit.unitId], randomUUID()),
    ]);
    expect(outcomes.filter(value => value.status === 'fulfilled')).toHaveLength(1);
    const first = outcomes.find(value => value.status === 'fulfilled')!;
    const admin = await createAdminWithToken();
    const counter = async (query: string) => app.inject({ method: 'GET', headers: admin.authHeader,
      url: `/api/v1/admin/orders/stats?search=${id}&${query}` });
    const pending = await counter('shipmentStatus=PENDING');
    expect(pending.statusCode, pending.body).toBe(200);
    expect(pending.json().data.dimensionCounts).toMatchObject({ shipmentStatus: { PENDING: 1 }, unitStatus: { READY: 1 }, paymentStatus: { NOT_REQUIRED: 1 } });
    await transitionOrderShipment(id, first.value.id, { status: 'SHIPPED', carrier: 'Fixture', trackingNumber: 'PHASE5F' });
    await transitionOrderShipment(id, first.value.id, { status: 'DELIVERED' });
    expect((await readAdvancedOrder(id)).dimensions.fulfillment.counts).toMatchObject({ READY: 2, DELIVERED: 1 });
    const secondUnit = advanced.units[1]!;
    const thirdUnit = advanced.units[2]!;
    const second = await allocateOrderShipment(id, [secondUnit.unitId], randomUUID());
    await transitionOrderShipment(id, second.id, { status: 'CANCELLED' });
    await expect(transitionOrderShipment(id, second.id, { status: 'DELIVERED' })).rejects.toMatchObject({ code: 'INVALID_ORDER_TRANSITION' });
    const replacement = await allocateOrderShipment(id, [secondUnit.unitId, thirdUnit.unitId], randomUUID());
    await transitionOrderShipment(id, replacement.id, { status: 'SHIPPED', carrier: 'Fixture', trackingNumber: 'PHASE5G-2' });
    await transitionOrderShipment(id, replacement.id, { status: 'DELIVERED' });
    expect((await readAdvancedOrder(id)).dimensions).toMatchObject({ fulfillment: { counts: { DELIVERED: 3 } }, logistics: { shippedUnits: 3, deliveredUnits: 3 } });
    expect((await counter('shipmentStatus=DELIVERED')).json().data.dimensionCounts.shipmentStatus.DELIVERED).toBe(1);
    await expect(recordOfflineRefund({ orderId: id, captureId: randomUUID(), actorId: buyer.user.id, reference: 'not-a-capture', idempotencyKey: randomUUID() }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('separates verified excess captures and applies unit and shipping refunds under the accepted capture lock', async () => {
    vi.spyOn(CheckoutService, 'priceOrder').mockResolvedValue({
      paymentAccount, paymentAccounts: [{ method: 'fixture', account: paymentAccount }],
      shipping: { id: 'ship', providerSlug: 'fixture', label: 'Shipping', amountMinor: 500 }, unpaidTimeoutMinutes: 30,
      tax: { totalTaxMinor: 300, shippingTaxMinor: 100, pricesIncludeTax: false, lines: [{ lineId: '0', taxMinor: 200 }] },
    });
    const buyer = await createUserWithToken();
    const product = await createTestProduct({ name: 'Paid unit fixture', stock: 5, price: 10 });
    const auth = { authorization: `Bearer ${buyer.token}` };
    const quote = await app.inject({ method: 'POST', url: '/api/v1/checkout/quotes', headers: auth, payload: {
      shippingAddress: address, shippingOptionId: 'fixture:ship', paymentMethod: 'fixture',
      source: { type: 'ITEMS', items: [{ productId: product.id, variantId: product.variants[0]!.id, quantity: 2 }] },
    } });
    expect(quote.statusCode, quote.body).toBe(201);
    const { quoteId, confirmationDigest } = quote.json().data;
    const response = await app.inject({ method: 'POST', url: '/api/v1/checkout/confirm',
      headers: { ...auth, 'idempotency-key': randomUUID() }, payload: { quoteId, confirmationDigest } });
    expect(response.statusCode, response.body).toBe(201);
    const orderId: string = response.json().data.order.id;
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.totalAmount.toString()).toBe('28');
    const provider = await prisma.paymentProviderAccount.upsert({ where: { namespace_merchantAccount_environment: paymentAccount },
      create: paymentAccount, update: {} });
    const payment = await prisma.payment.create({ data: { orderId, providerKey: provider.providerKey, paymentMethod: 'fixture',
      amount: order.totalAmount, currency: order.currency, idempotencyKey: randomUUID(), status: 'PENDING' } });
    await recordPaymentSucceeded({ paymentId: payment.id, providerPaymentId: randomUUID() });
    const second = await prisma.payment.create({ data: { orderId, providerKey: provider.providerKey, paymentMethod: 'fixture',
      amount: order.totalAmount, currency: order.currency, attemptNumber: 2, idempotencyKey: randomUUID(), status: 'PENDING' } });
    await recordPaymentSucceeded({ paymentId: second.id, providerPaymentId: randomUUID() });
    const snapshot = await readAdvancedOrder(orderId);
    expect(snapshot.dimensions.refund).toMatchObject(shippingRefundBalance.before);
    expect(snapshot.dimensions.payment.correctionCaptureIds).toHaveLength(1);
    expect(snapshot.units.every(unit => unit.status === 'READY')).toBe(true);
    expect(await prisma.eventRecord.count({ where: { type: 'order.funding_ready', aggregateId: orderId } })).toBe(1);
    const captureId = snapshot.dimensions.payment.acceptedCaptureId!;
    const refund = (overrides: Partial<Parameters<typeof recordOfflineRefund>[0]>) => recordOfflineRefund({
      orderId, captureId, actorId: buyer.user.id, reference: randomUUID(), idempotencyKey: randomUUID(), ...overrides,
    });
    const unit = snapshot.units[0]!;
    await refund({ mode: 'PARTIAL', amount: '120', allocations: [
      { kind: 'ITEM_MERCHANDISE', orderItemId: unit.orderItemId, unitId: unit.unitId, amount: '100' },
      { kind: 'ITEM_TAX', orderItemId: unit.orderItemId, unitId: unit.unitId, amount: '20' },
    ] });
    const admin = await createAdminWithToken();
    const mockCalls: Array<[string, string]> = [];
    await prisma.pluginInstall.create({ data: { slug: 'fixture', name: 'Refund fixture', version: '1.0.0', source: 'local-zip', manifestJson: {} } });
    const installation = await prisma.pluginInstallation.create({ data: { pluginSlug: 'fixture', instanceKey: 'default' } });
    await prisma.paymentProviderBinding.create({ data: { installationId: installation.id, providerKey: provider.providerKey } });
    const adapter = vi.spyOn(contractRuntime, 'callContract').mockImplementation(async (_slug, _contract, _version, method, payload) => {
      if (method === 'describe') return { account: paymentAccount, idempotentSubmission: true, queryByRequestKey: true };
      const request = payload as { providerRequestKey: string };
      mockCalls.push([method, request.providerRequestKey]);
      if (method === 'request') throw new ApiError('PLUGIN_TIMEOUT');
      return { ...request, providerRefundId: 'verified-refund-fixture', status: 'SUCCEEDED', observedAt: new Date().toISOString(), requestClosed: true };
    });
    try {
      const path = `/api/v1/admin/orders/${orderId}`;
      const command = { captureId, currency: 'USD', mode: 'PARTIAL', amount: '130', allocations: [
        { kind: 'SHIPPING', amount: '125' }, { kind: 'SHIPPING_TAX', amount: '5' },
      ] };
      const headers = { ...admin.authHeader, 'idempotency-key': randomUUID() };
      const queued = await app.inject({ method: 'POST', url: `${path}/refund-requests`, headers, payload: command });
      expect(queued.statusCode, queued.body).toBe(202);
      const { id: requestId } = queued.json().data.request;
      expect((await app.inject({ method: 'POST', url: `${path}/refund-requests`, headers, payload: command })).json().data.request.id).toBe(requestId);
      const due = () => prisma.providerRefundRequest.update({ where: { id: requestId }, data: { nextReconcileAt: new Date(0) } });
      const { providerRequestKey } = await due();
      expect(await reconcileProviderRefundRequests('test-fixture')).toBe(1);
      const refunds = await app.inject({ method: 'GET', url: `${path}/refunds`, headers: admin.authHeader });
      expect(refunds.json().data.captures.find((item: { captureId: string }) => item.captureId === captureId).refunds)
        .toContainEqual(expect.objectContaining({ providerRequestId: requestId, providerRequestStatus: 'UNKNOWN' }));
      const recovery = await app.inject({ method: 'GET', url: `${path}/refund-requests/${requestId}`, headers: admin.authHeader });
      expect(recovery.json().data.request).toMatchObject({ id: requestId, status: 'UNKNOWN' });
      await due();
      expect(await reconcileProviderRefundRequests('test-fixture')).toBe(1);
      expect(await prisma.providerRefundRequest.findUniqueOrThrow({ where: { id: requestId } })).toMatchObject({ status: 'SUCCEEDED' });
      expect(mockCalls).toEqual([['request', providerRequestKey], ['queryByRequestKey', providerRequestKey]]);
    } finally {
      adapter.mockRestore();
      await prisma.pluginInstall.delete({ where: { slug: 'fixture' } });
    }
    const shippingFact = await prisma.eventRecord.findFirstOrThrow({ where: { type: 'order.refund_allocated', aggregateId: orderId }, orderBy: { occurredAt: 'desc' } });
    expect(shippingFact.data).toMatchObject({ allocations: [{ kind: 'SHIPPING', amountMinor: '125' }, { kind: 'SHIPPING_TAX', amountMinor: '5' }] });
    expect((await readAdvancedOrder(orderId)).dimensions.refund).toMatchObject(shippingRefundBalance.after);
    const contenders = await Promise.allSettled([1, 2].map(() => refund({
      mode: 'PARTIAL', amount: '250', allocations: [{ kind: 'SHIPPING', amount: '250' }],
    })));
    expect(contenders.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(contenders.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'PAYMENT_IDEMPOTENCY_CONFLICT' } });
    const full = await refund({ mode: 'FULL' });
    expect(full.refund.amount.toString()).toBe('23');
    await refund({ captureId: snapshot.dimensions.payment.correctionCaptureIds[0]!, requireUnapplied: true });
    expect((await readAdvancedOrder(orderId)).dimensions.refund).toMatchObject({ completedMinor: '2800', refundableMinor: '0' });
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: product.variants[0]!.id } })).stock).toBe(3);
  });

  it('retains the original unknown nonphysical execution and rejects conflicting or stale observations', async () => {
    registerFulfillmentPolicy('digital', { requiresShippingAddress: false, requiresShippingQuote: false, tracksInventory: false });
    vi.spyOn(CheckoutService, 'priceOrder').mockResolvedValue({
      paymentAccount, paymentAccounts: [{ method: 'fixture', account: paymentAccount }], shipping: null, unpaidTimeoutMinutes: 30,
      tax: { totalTaxMinor: 0, shippingTaxMinor: 0, pricesIncludeTax: false, lines: [{ lineId: '0', taxMinor: 0 }] },
    });
    const buyer = await createUserWithToken();
    const product = await createTestProduct({ name: 'Digital fixture', price: 0 });
    await prisma.product.update({ where: { id: product.id }, data: { productType: 'digital', requiresShipping: false } });
    const auth = { authorization: `Bearer ${buyer.token}` };
    const quote = await app.inject({ method: 'POST', url: '/api/v1/checkout/quotes', headers: auth, payload: {
      paymentMethod: 'fixture', source: { type: 'ITEMS', items: [{ productId: product.id, variantId: product.variants[0]!.id, quantity: 2 }] },
    } });
    expect(quote.statusCode, quote.body).toBe(201);
    const { quoteId, confirmationDigest } = quote.json().data;
    const response = await app.inject({ method: 'POST', url: '/api/v1/checkout/confirm',
      headers: { ...auth, 'idempotency-key': randomUUID() }, payload: { quoteId, confirmationDigest } });
    expect(response.statusCode, response.body).toBe(201);
    const id: string = response.json().data.order.id;
    const unit = (await readAdvancedOrder(id)).units[0]!;
    expect(unit.kind).toBe('DIGITAL');
    await expect(allocateOrderShipment(id, [unit.unitId], randomUUID())).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const key = randomUUID();
    const admin = await createAdminWithToken();
    const historyPath = `/api/v1/admin/orders/${id}/units/${unit.unitId}/executions`;
    const manualStart = await app.inject({ method: 'POST', url: historyPath, headers: { ...admin.authHeader, 'idempotency-key': key } });
    expect(manualStart.statusCode, manualStart.body).toBe(200);
    const execution = manualStart.json().data as { id: string };
    const unknown = { outcome: 'UNKNOWN' as const, sourceEventKey: 'timeout', sourceRevision: '2', evidence: {} };
    const first = await observeUnitFulfillment(id, execution.id, unknown);
    expect((await observeUnitFulfillment(id, execution.id, unknown)).id).toBe(first.id);
    await expect(startUnitFulfillment(id, unit.unitId, randomUUID())).rejects.toMatchObject({ code: 'INVALID_ORDER_TRANSITION' });
    expect((await startUnitFulfillment(id, unit.unitId, key)).id).toBe(execution.id);
    expect((await observeUnitFulfillment(id, execution.id, { ...unknown, evidence: { changed: true } })).disposition).toBe('CONFLICT');
    expect((await observeUnitFulfillment(id, execution.id, { ...unknown, sourceEventKey: 'old', sourceRevision: '1' })).disposition).toBe('STALE');
    await observeUnitFulfillment(id, execution.id, { ...unknown, outcome: 'SUCCEEDED', sourceEventKey: 'settled', sourceRevision: '3' });
    expect((await readAdvancedOrder(id)).units[0]?.status).toBe('DELIVERED');
    const history = await readUnitExecutionHistory(id, unit.unitId);
    expect(history.executions).toHaveLength(1);
    expect(history.executions[0]).toMatchObject({ id: execution.id, owner: 'MANUAL', status: 'SUCCEEDED' });
    expect(history.executions[0]?.observations.map(row => row.disposition).sort()).toEqual(['APPLIED', 'APPLIED', 'CONFLICT', 'STALE']);
    await expect(readUnitExecutionHistory(randomUUID(), unit.unitId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await app.inject({ method: 'GET', url: historyPath, headers: auth })).statusCode).toBe(403);
    const wire = await app.inject({ method: 'GET', url: historyPath, headers: admin.authHeader });
    expect(wire.statusCode, wire.body).toBe(200);
    const wireHistory = unitExecutionHistory.parse(wire.json().data);
    expect(wireHistory.executions[0]?.observations.filter(row => row.outcome === null)).toHaveLength(2);

    const slug = `delivery-fixture-${randomUUID().slice(0, 8)}`;
    const secondUnit = (await readAdvancedOrder(id)).units[1]!;
    await prisma.pluginInstall.create({ data: { slug, name: slug, version: '1.0.0', source: 'local-zip', manifestJson: {} } });
    await prisma.pluginInstallation.create({ data: { pluginSlug: slug, instanceKey: 'default' } });
    let dispatched!: (requestKey: string) => void;
    let release!: () => void;
    const started = new Promise<string>(resolve => { dispatched = resolve; });
    const responseLost = new Promise<void>(resolve => { release = resolve; });
    const provider = vi.spyOn(contractRuntime, 'callContract').mockImplementation(async (_slug, _contract, _version, method, payload) => {
      const { requestKey } = payload as { requestKey: string };
      if (method === 'fulfillUnit') {
        dispatched(requestKey);
        await responseLost;
        throw new ApiError('PLUGIN_TIMEOUT');
      }
      return { outcome: 'SUCCEEDED', sourceEventKey: 'verified-query', evidence: { requestKey } };
    });
    const dispatch = dispatchUnitFulfillment(id, secondUnit.unitId, randomUUID(), slug);
    try {
      const originalKey = await Promise.race([started, dispatch.then(() => { throw new Error('Provider was not dispatched'); })]);
      const executionId = (await readUnitExecutionHistory(id, secondUnit.unitId)).executions[0]!.id;
      expect(await recoverUnitFulfillment(id, executionId)).toMatchObject({ status: 'UNKNOWN' });
      expect(provider).toHaveBeenCalledTimes(1);
      release();
      expect(await dispatch).toMatchObject({ status: 'UNKNOWN' });
      await prisma.fulfillmentExecution.update({ where: { id: executionId }, data: { updatedAt: new Date(0) } });
      expect(await recoverUnitFulfillment(id, executionId)).toMatchObject({ status: 'SUCCEEDED' });
      expect(provider.mock.calls.map(([, , , method, payload]) => [method, (payload as { requestKey: string }).requestKey])).toEqual([
        ['fulfillUnit', originalKey], ['queryUnitExecution', originalKey],
      ]);
    } finally {
      release();
      await dispatch.catch(() => undefined);
      provider.mockRestore();
      await prisma.pluginInstall.delete({ where: { slug } });
    }
  });

  it('resumes an eligible session and switches only after querying the previous account, without extending the deadline', async () => {
    const firstAccount = { ...paymentAccount, merchantAccount: 'switch-first' };
    const otherAccount = { ...paymentAccount, merchantAccount: 'switch-next' };
    const first = await prisma.paymentProviderAccount.create({ data: firstAccount });
    const other = await prisma.paymentProviderAccount.create({ data: otherAccount });
    for (const slug of ['first', 'next']) {
      await prisma.pluginInstall.create({ data: { slug, name: slug, version: '1.0.0', source: 'local-zip', manifestJson: {} } });
      await prisma.pluginInstallation.create({ data: { pluginSlug: slug, instanceKey: 'default', enabled: true } });
    }
    vi.spyOn(CheckoutService, 'priceOrder').mockResolvedValue({
      paymentAccount: firstAccount, paymentAccounts: [{ method: 'first', account: firstAccount }, { method: 'next', account: otherAccount }],
      shipping: { id: 'free', providerSlug: 'fixture', label: 'Free', amountMinor: 0 }, unpaidTimeoutMinutes: 30,
      tax: { totalTaxMinor: 0, shippingTaxMinor: 0, pricesIncludeTax: false, lines: [{ lineId: '0', taxMinor: 0 }] },
    });
    const binder = vi.spyOn(paymentProviders, 'bindPaymentProviderAccount').mockImplementation(async (slug, currency, accept) => {
      const selected = slug === 'first' ? firstAccount : otherAccount;
      accept?.(selected);
      return { account: slug === 'first' ? first : other, description: {
        account: selected, displayName: slug, supportedCurrencies: [currency], unpaidTimeoutMinutes: 30, requiresManualConfirmation: true,
      } };
    });
    const providerCall = vi.spyOn(contractRuntime, 'callContract');
    let nextAccountDrift = true;
    let enterFirst!: () => void;
    let releaseFirst!: () => void;
    const firstEntered = new Promise<void>(resolve => { enterFirst = resolve; });
    const firstMayReturn = new Promise<void>(resolve => { releaseFirst = resolve; });
    providerCall.mockImplementation(async (slug, _contract, _version, method, payload) => {
      if (method === 'describe') return { displayName: slug, supportedCurrencies: ['USD'], requiresManualConfirmation: true, unpaidTimeoutMinutes: 30,
        account: slug === 'first' ? firstAccount : nextAccountDrift ? { ...otherAccount, merchantAccount: 'changed' } : otherAccount };
      const request = payload as { requestKey?: string; idempotencyKey?: string };
      const query = method === 'queryByRequestKey';
      if (!query && slug === 'first') { enterFirst(); await firstMayReturn; }
      return {
        account: slug === 'first' ? firstAccount : otherAccount,
        requestKey: request.requestKey ?? request.idempotencyKey!, sessionId: slug + '-session',
        amountMinor: 1000, currency: 'USD', observedAt: new Date().toISOString(), status: query ? 'expired' : 'pending',
        action: { type: 'instructions', text: 'Test fixture' }, captures: [], canStillBeCharged: !query, requestClosed: query,
      };
    });
    try {
      const buyer = await createUserWithToken();
      const product = await createTestProduct({ name: 'Channel fixture', stock: 4, price: 10 });
      const auth = { authorization: `Bearer ${buyer.token}` };
      const quote = await app.inject({ method: 'POST', url: '/api/v1/checkout/quotes', headers: auth, payload: {
        shippingAddress: address, shippingOptionId: 'fixture:free', paymentMethod: 'first',
        source: { type: 'ITEMS', items: [{ productId: product.id, variantId: product.variants[0]!.id, quantity: 1 }] },
      } });
      expect(quote.statusCode, quote.body).toBe(201);
      const { quoteId, confirmationDigest } = quote.json().data;
      const response = await app.inject({ method: 'POST', url: '/api/v1/checkout/confirm',
        headers: { ...auth, 'idempotency-key': randomUUID() }, payload: { quoteId, confirmationDigest } });
      expect(response.statusCode, response.body).toBe(201);
      const orderId: string = response.json().data.order.id;
      const route = `/api/v1/payments/orders/${orderId}/channels`;
      const getChannels = async () => {
        const result = await app.inject({ method: 'GET', url: route, headers: auth });
        expect(result.statusCode, result.body).toBe(200);
        expect(result.headers['cache-control']).toBe('private, no-store');
        return orderPaymentChannels.parse(result.json().data);
      };
      expect((await app.inject({ method: 'GET', url: route })).statusCode).toBe(401);
      const stranger = await createUserWithToken();
      expect((await app.inject({ method: 'GET', url: route, headers: stranger.authHeader })).statusCode).toBe(404);
      const initial = await getChannels();
      expect(initial).toMatchObject(orderPaymentChannelCases.beforeAttempt);
      expect(initial.channels).toMatchObject([{ pluginSlug: 'first', eligible: true }, { pluginSlug: 'next', eligible: false, reason: 'PAYMENT_METHOD_MISMATCH' }]);
      nextAccountDrift = false;
      expect((await getChannels()).channels.every(channel => channel.eligible)).toBe(true);
      expect(await prisma.payment.count({ where: { orderId } })).toBe(0);
      const recover = () => app.inject({ method: 'POST', url: '/api/v1/payments/resume', headers: auth, payload: {
        orderId, existingOnly: true, returnUrl: new URL('/paid', env.STOREFRONT_URL).href, cancelUrl: new URL('/cancel', env.STOREFRONT_URL).href,
      } });
      expect((await recover()).statusCode).toBe(409);
      expect(await prisma.payment.count({ where: { orderId } })).toBe(0);
      const frozen = (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).unpaidExpiresAt;
      const input = { orderId, userId: buyer.user.id, email: buyer.user.email,
        returnUrl: 'http://localhost/paid', cancelUrl: 'http://localhost/cancel' };
      const opening = createPaymentSession({ ...input, pluginSlug: 'first', idempotencyKey: randomUUID() });
      try {
        await Promise.race([firstEntered, opening.then(() => { throw new Error('Expected a reserved payment in flight'); })]);
        const inFlight = await getChannels();
        expect(inFlight.latestAttempt).toMatchObject({ status: orderPaymentChannelCases.inFlight.status, sessionStatus: orderPaymentChannelCases.inFlight.sessionStatus });
        expect(inFlight.channels.every(channel => !channel.eligible && channel.reason === orderPaymentChannelCases.inFlight.channelReason)).toBe(true);
        await expect(createPaymentSession({ ...input, pluginSlug: 'next', idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: 'PAYMENT_ATTEMPT_OPEN' });
      } finally { releaseFirst(); }
      const opened = await opening;
      expect(await getChannels()).toMatchObject({ recovery: orderPaymentChannelCases.activeSession.recovery, latestAttempt: { sessionStatus: 'AVAILABLE' } });
      expect((await recover()).json().data.paymentId).toBe(opened.paymentId);
      expect((await resumePaymentSession(input)).paymentId).toBe(opened.paymentId);
      await expect(createPaymentSession({ ...input, pluginSlug: 'next', idempotencyKey: randomUUID() })).rejects.toMatchObject({ code: 'PAYMENT_SESSION_STILL_CHARGEABLE' });
      await prisma.payment.update({ where: { id: opened.paymentId }, data: { expiresAt: new Date(0) } });
      expect(await getChannels()).toMatchObject({ recovery: orderPaymentChannelCases.expiredSession.recovery, latestAttempt: { sessionStatus: 'EXPIRED' } });
      const switchResult = await app.inject({ method: 'POST', url: '/api/v1/payments/create-session', headers: auth, payload: {
        orderId, paymentMethod: 'next', idempotencyKey: randomUUID(),
      } });
      expect(switchResult.statusCode, switchResult.body).toBe(200);
      const switched = switchResult.json().data;
      expect(switched.paymentId).not.toBe(opened.paymentId);
      expect(new Date(switched.expiresAt).getTime()).toBeLessThanOrEqual(frozen!.getTime());
      expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).unpaidExpiresAt).toEqual(frozen);
      expect(providerCall.mock.calls.filter(([, , , method]) => method !== 'describe').map(([slug, , , method]) => [slug, method])).toEqual([
        ['first', 'createSession'], ['first', 'queryByRequestKey'], ['next', 'createSession'],
      ]);
      const late = { paymentId: switched.paymentId, providerPaymentId: randomUUID(), providerEventId: randomUUID() };
      await withCommerceTestClock(true, 31 * 60_000, async () => {
        await Promise.all([OrderService.cancelExpiredUnpaidOrders(), recordPaymentSucceeded(late)]);
        // A scan that sees the callback lock skips this row until the next tick.
        await OrderService.cancelExpiredUnpaidOrders();
      });
      expect(await recordPaymentSucceeded(late)).toBe(false);
      const final = await readAdvancedOrder(orderId);
      expect(final.dimensions.payment).toMatchObject({ acceptedCaptureId: null, correctionCaptureIds: [expect.any(String)] });
      expect(await prisma.paymentLedger.findUniqueOrThrow({ where: { id: final.dimensions.payment.correctionCaptureIds[0]! } })).toMatchObject({ refundReason: 'late_order_payment' });
      expect(final.units.map(unit => unit.status)).toEqual(['CANCELLED']);
      expect(await prisma.eventRecord.count({ where: { aggregateId: orderId, type: 'order.funding_ready' } })).toBe(0);
      expect(await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).toMatchObject({ status: 'CANCELLED' });
    } finally {
      binder.mockRestore(); providerCall.mockRestore();
      await prisma.pluginInstallation.deleteMany({ where: { pluginSlug: { in: ['first', 'next'] } } });
      await prisma.pluginInstall.deleteMany({ where: { slug: { in: ['first', 'next'] } } });
    }
  });
});
