import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { orderPaymentChannels, unitExecutionHistory, type PluginEvent } from '@jiffoo/shared';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/config/database';
import { assertCurrentDatabase } from '@/config/test-lane';
import { CheckoutService } from '@/core/checkout/service';
import { readAdvancedOrder } from '@/core/order/advanced-read';
import { OrderService } from '@/core/order/service';
import { allocateOrderShipment, dispatchUnitFulfillment, observeUnitFulfillment, readUnitExecutionHistory, recoverUnitFulfillment, startUnitFulfillment, transitionOrderShipment } from '@/core/order/fulfillment';
import { recordOfflineRefund, type RefundTx } from '@/core/payment/refunds';
import { reconcileProviderRefundRequests } from '@/core/payment/refund-requests';
import { recordPaymentSucceeded } from '@/core/payment/reconciliation';
import { clearFulfillmentPolicies, registerFulfillmentPolicy } from '@/core/shared/fulfillment-policy';
import * as paymentProviders from '@/core/payment/provider-account';
import * as paymentService from '@/core/payment/service';
import * as contractRuntime from '@/core/extensions/runtime/plugin-runtime';
import { createPaymentSession, resumePaymentSession } from '@/core/payment/session';
import { createTestApp } from '../helpers/create-test-app';
import { createAdminWithToken, createUserWithToken } from '../helpers/auth';
import { createTestProduct } from '../helpers/fixtures';
import { truncateOrderFixtures } from '../helpers/db';
import { createWorkerEventDelivery } from '@/worker-events';
import { syncEventSubscriptions } from '@/infra/events/emit';
import { ApiError } from '@/utils/api-errors';
import { withCommerceTestClock } from '@/core/shared/commerce-clock';
import { env } from '@/config/env';

const paymentAccount = { namespace: 'advanced-runtime-test', merchantAccount: 'fixture', environment: 'test' } as const;
const { orderPaymentChannelCases, shippingRefundBalance } = JSON.parse(readFileSync(new URL('../../../../packages/shared/contracts/advanced-order.fixtures.json', import.meta.url), 'utf8'));
const address = { type: 'INLINE', address: {
  firstName: 'Test', lastName: 'Buyer', phone: '+1-555-0133', addressLine1: '1 Test Lane',
  city: 'Toronto', state: 'ON', postalCode: 'M5V 2T6', country: 'CA',
} };
const digest = (token: string) => createHash('sha256').update(token).digest();

describe('advanced purchase on the certified database', () => {
  let app: FastifyInstance;
  let validated = false;
  const guestIds: string[] = [];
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
    await prisma.checkoutQuote.deleteMany({ where: { guestPrincipalId: { in: guestIds } } });
    await prisma.checkoutGuestPrincipal.deleteMany({ where: { id: { in: guestIds } } });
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
    const allocationKey = randomUUID();
    const replacement = await allocateOrderShipment(id, [secondUnit.unitId, thirdUnit.unitId], allocationKey);
    const allocate = (unitIds: string[]) => app.inject({ method: 'POST', url: `/api/v1/admin/orders/${id}/shipments`,
      headers: { ...admin.authHeader, 'idempotency-key': allocationKey }, payload: { unitIds } });
    const reordered = await allocate([thirdUnit.unitId, secondUnit.unitId]);
    expect(reordered.statusCode, reordered.body).toBe(200);
    expect(reordered.json().data.id).toBe(replacement.id);
    const changed = await allocate([secondUnit.unitId]);
    expect(changed.statusCode, changed.body).toBe(409);
    expect(changed.json().error.code).toBe('ORDER_IDEMPOTENCY_CONFLICT');
    expect(await prisma.shipment.count({ where: { orderId: id } })).toBe(3);
    expect((await readAdvancedOrder(id)).shipments.find(row => row.id === replacement.id)?.unitIds)
      .toEqual([secondUnit.unitId, thirdUnit.unitId].sort());
    await transitionOrderShipment(id, replacement.id, { status: 'SHIPPED', carrier: 'Fixture', trackingNumber: 'PHASE5G-2' });
    await transitionOrderShipment(id, replacement.id, { status: 'DELIVERED' });
    expect((await readAdvancedOrder(id)).dimensions).toMatchObject({ fulfillment: { counts: { DELIVERED: 3 } }, logistics: { shippedUnits: 3, deliveredUnits: 3 } });
    for (const dimension of ['shipmentStatus', 'unitStatus'] as const) {
      const filtered = await counter(`${dimension}=DELIVERED`);
      expect(filtered.statusCode, filtered.body).toBe(200);
      expect(filtered.json().data.dimensionCounts[dimension].DELIVERED).toBe(1);
      const excluded = await counter(`${dimension}=FAILED`);
      expect(excluded.statusCode, excluded.body).toBe(200);
      expect(excluded.json().data.dimensionCounts[dimension].DELIVERED).toBe(0);
    }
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
    const session = randomBytes(32).toString('base64url');
    const guestHeaders = { 'x-checkout-guest': session };
    const guest = await prisma.checkoutGuestPrincipal.create({ data: { sessionDigest: digest(session), expiresAt: new Date(Date.now() + 600_000) } });
    guestIds.push(guest.id);
    const guestSetting = await prisma.systemSettings.findUnique({ where: { id: 'system' }, select: { guestCheckoutEnabled: true } });
    await prisma.systemSettings.upsert({ where: { id: 'system' }, update: { guestCheckoutEnabled: true },
      create: { id: 'system', guestCheckoutEnabled: true } });
    let orderId: string;
    try {
      const quote = await app.inject({ method: 'POST', url: '/api/v1/checkout/quotes', headers: guestHeaders, payload: {
        customerEmail: buyer.user.email, shippingAddress: address, shippingOptionId: 'fixture:ship', paymentMethod: 'fixture',
        source: { type: 'ITEMS', items: [{ productId: product.id, variantId: product.variants[0]!.id, quantity: 2 }] },
      } });
      expect(quote.statusCode, quote.body).toBe(201);
      const { quoteId, confirmationDigest } = quote.json().data;
      const response = await app.inject({ method: 'POST', url: '/api/v1/checkout/confirm',
        headers: { ...guestHeaders, 'idempotency-key': randomUUID() }, payload: { quoteId, confirmationDigest } });
      expect(response.statusCode, response.body).toBe(201);
      orderId = response.json().data.order.id;
    } finally {
      await prisma.systemSettings.update({ where: { id: 'system' }, data: { guestCheckoutEnabled: guestSetting?.guestCheckoutEnabled ?? false } });
    }
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order).toMatchObject({ userId: null, guestPrincipalId: guest.id });
    expect(order.totalAmount.toString()).toBe('28');
    const provider = await prisma.paymentProviderAccount.upsert({ where: { namespace_merchantAccount_environment: paymentAccount },
      create: paymentAccount, update: {} });
    const sessionMarker = `private-session-${randomUUID()}`;
    const actionMarker = `private-action-${randomUUID()}`;
    const payment = await prisma.payment.create({ data: { orderId, providerKey: provider.providerKey, paymentMethod: 'fixture',
      amount: order.totalAmount, currency: order.currency, idempotencyKey: randomUUID(), status: 'PENDING',
      sessionId: sessionMarker, actionJson: { type: 'instructions', text: actionMarker } } });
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
    const admin = await createAdminWithToken();
    const adminPath = `/api/v1/admin/orders/${orderId}`;
    const merchandise = { kind: 'ITEM_MERCHANDISE' as const, orderItemId: unit.orderItemId, unitId: unit.unitId, amount: '100' };
    const itemTax = { ...merchandise, kind: 'ITEM_TAX' as const, amount: '20' };
    const refundEffects = () => Promise.all([
      prisma.refund.count({ where: { orderId } }), prisma.refundAllocation.count({ where: { orderId } }),
      prisma.refundLedger.count({ where: { orderId } }), prisma.paymentLedger.count({ where: { orderId, eventType: 'REFUNDED' } }),
      prisma.eventRecord.count({ where: { aggregateId: orderId, type: 'order.refund_allocated' } }),
    ]);
    const initialEffects = await refundEffects();
    for (const [allocations, amount, status, code] of [
      [[{ ...merchandise, unitId: randomUUID() }], '100', 400, 'VALIDATION_ERROR'],
      [[merchandise, merchandise], '200', 400, 'VALIDATION_ERROR'],
      [[merchandise, itemTax], '119', 400, 'VALIDATION_ERROR'],
      [[{ ...itemTax, amount: '101' }], '101', 409, 'PAYMENT_IDEMPOTENCY_CONFLICT'],
    ] as const) {
      const rejected = await app.inject({ method: 'POST', url: `${adminPath}/refunds`,
        headers: { ...admin.authHeader, 'idempotency-key': randomUUID() }, payload: {
          captureId, currency: 'USD', mode: 'PARTIAL', amount, allocations, reference: randomUUID(), referenceNamespace: 'test-allocations',
        } });
      expect(rejected.statusCode, rejected.body).toBe(status);
      expect(rejected.json().error.code).toBe(code);
    }
    expect(await refundEffects()).toEqual(initialEffects);
    expect((await readAdvancedOrder(orderId)).dimensions.refund).toEqual(snapshot.dimensions.refund);
    const partial = await refund({ mode: 'PARTIAL', amount: '120', allocations: [merchandise, itemTax] });
    const partialRows = await prisma.refundAllocation.findMany({ where: { refundId: partial.refund.id }, orderBy: { kind: 'asc' } });
    expect(partialRows.map(row => ({ kind: row.kind, unitId: row.fulfillmentUnitId, orderItemId: row.orderItemId, amount: row.amount.toFixed(2) })))
      .toEqual([{ ...merchandise, amount: '1.00' }, { ...itemTax, amount: '0.20' }]);

    const buyerPath = `/api/v1/orders/${orderId}/advanced`;
    const guestPath = `/api/v1/orders/${orderId}/guest/advanced`;
    const stranger = await createUserWithToken();
    const adminRead = await app.inject({ method: 'GET', url: `${adminPath}/advanced`, headers: admin.authHeader });
    expect(adminRead.statusCode, adminRead.body).toBe(200);
    expect(adminRead.json().data.dimensions).toMatchObject({
      payment: { acceptedCaptureId: captureId, correctionCaptureIds: snapshot.dimensions.payment.correctionCaptureIds },
      promotion: expect.any(Object), commission: expect.any(Object), refund: { completedMinor: '120' },
    });
    const guestRead = await app.inject({ method: 'GET', url: guestPath, headers: guestHeaders });
    expect(guestRead.statusCode, guestRead.body).toBe(200);
    expect(guestRead.headers['cache-control']).toBe('private, no-store');
    for (const privateValue of [sessionMarker, actionMarker, captureId, ...snapshot.dimensions.payment.correctionCaptureIds]) {
      expect(guestRead.body).not.toContain(privateValue);
    }
    const publicOrder = guestRead.json().data;
    expect(publicOrder).toMatchObject({ orderId, evidence: 'UNIT_LEVEL', units: expect.arrayContaining([
      expect.objectContaining({ unitId: unit.unitId, refundableMerchandiseMinor: '900', refundableItemTaxMinor: '80' }),
    ]), dimensions: { refund: { completedMinor: '120' } } });
    expect(Object.keys(publicOrder.dimensions).sort()).toEqual(['fulfillment', 'logistics', 'payment', 'refund']);
    expect(Object.keys(publicOrder.dimensions.payment).sort()).toEqual(['deadline', 'status']);
    expect((await app.inject({ method: 'GET', url: buyerPath, headers: auth })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: `${adminPath}/advanced`, headers: auth })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: guestPath,
      headers: { 'x-checkout-guest': randomBytes(32).toString('base64url') } })).statusCode).toBe(404);

    await prisma.user.update({ where: { id: buyer.user.id }, data: { emailVerified: true } });
    const claim = randomBytes(32).toString('base64url');
    await prisma.guestOrderCredential.create({ data: { orderId, purpose: 'CLAIM', digest: digest(claim), expiresAt: new Date(Date.now() + 60_000) } });
    const claimed = await app.inject({ method: 'POST', url: `/api/v1/orders/${orderId}/claim`, headers: auth, payload: { token: claim } });
    expect(claimed.statusCode, claimed.body).toBe(200);
    const ownerRead = await app.inject({ method: 'GET', url: buyerPath, headers: auth });
    expect(ownerRead.statusCode, ownerRead.body).toBe(200);
    expect(ownerRead.headers['cache-control']).toBe('private, no-store');
    expect(ownerRead.json().data).toEqual(publicOrder);
    expect((await app.inject({ method: 'GET', url: buyerPath, headers: stranger.authHeader })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: guestPath, headers: guestHeaders })).statusCode).toBe(404);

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
    const allocated = await prisma.refundAllocation.groupBy({
      by: ['kind', 'fulfillmentUnitId'], where: { orderId, refund: { paymentLedgerId: captureId } }, _sum: { amount: true },
    });
    expect(allocated.map(row => [row.kind, row.fulfillmentUnitId, row._sum.amount?.toFixed(2)]))
      .toEqual(expect.arrayContaining([
        ['ITEM_MERCHANDISE', unit.unitId, '10.00'], ['ITEM_TAX', unit.unitId, '1.00'],
        ['ITEM_MERCHANDISE', snapshot.units[1]!.unitId, '10.00'], ['ITEM_TAX', snapshot.units[1]!.unitId, '1.00'],
        ['SHIPPING', null, '5.00'], ['SHIPPING_TAX', null, '1.00'],
      ]));
    expect(allocated).toHaveLength(6);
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
      paymentMethod: 'fixture', source: { type: 'ITEMS', items: [{ productId: product.id, variantId: product.variants[0]!.id, quantity: 3 }] },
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

      const retryUnit = (await readAdvancedOrder(id)).units[2]!;
      const start = (clientKey: string) => app.inject({ method: 'POST',
        url: `/api/v1/admin/orders/${id}/units/${retryUnit.unitId}/executions`,
        headers: { ...admin.authHeader, 'idempotency-key': clientKey }, payload: { provider: slug } });
      provider.mockClear();
      provider.mockRejectedValueOnce(new ApiError('PLUGIN_TIMEOUT'));
      const firstKey = randomUUID(), nextKey = randomUUID();
      const firstStart = await start(firstKey);
      expect(firstStart.statusCode, firstStart.body).toBe(200);
      const unresolved = firstStart.json().data as { id: string; status: string };
      expect(unresolved.status).toBe('UNKNOWN');
      const earlyRetry = await start(nextKey);
      expect(earlyRetry.statusCode, earlyRetry.body).toBe(409);
      expect(earlyRetry.json().error.code).toBe('INVALID_ORDER_TRANSITION');
      expect((await readUnitExecutionHistory(id, retryUnit.unitId)).executions.map(row => row.id)).toEqual([unresolved.id]);
      expect(provider).toHaveBeenCalledTimes(1);

      await prisma.fulfillmentExecution.update({ where: { id: unresolved.id }, data: { updatedAt: new Date(0) } });
      provider.mockResolvedValueOnce({ outcome: 'NOT_EXECUTED', sourceEventKey: 'confirmed-absent', evidence: { confirmed: true } });
      const recovered = await app.inject({ method: 'POST',
        url: `/api/v1/admin/orders/${id}/executions/${unresolved.id}/recover`, headers: admin.authHeader });
      expect(recovered.statusCode, recovered.body).toBe(200);
      expect(recovered.json().data).toMatchObject({ id: unresolved.id, status: 'NOT_EXECUTED' });
      expect((await start(firstKey)).json().data).toMatchObject({ id: unresolved.id, status: 'NOT_EXECUTED' });
      expect(provider).toHaveBeenCalledTimes(2);

      provider.mockResolvedValueOnce({ outcome: 'SUCCEEDED', sourceEventKey: 'verified-retry', evidence: { confirmed: true } });
      const retry = await start(nextKey);
      expect(retry.statusCode, retry.body).toBe(200);
      expect(retry.json().data).toMatchObject({ id: expect.any(String), status: 'SUCCEEDED' });
      expect(retry.json().data.id).not.toBe(unresolved.id);
      expect((await start(nextKey)).json().data).toEqual(retry.json().data);
      const calls = provider.mock.calls.map(([, , , method, payload]) => [method, (payload as { requestKey: string }).requestKey]);
      expect(calls).toEqual([
        ['fulfillUnit', expect.any(String)], ['queryUnitExecution', calls[0]![1]], ['fulfillUnit', expect.any(String)],
      ]);
      expect(calls[2]![1]).not.toBe(calls[0]![1]);
      expect((await readUnitExecutionHistory(id, retryUnit.unitId)).executions.map(({ sequence, status }) => ({ sequence, status })))
        .toEqual([{ sequence: 2, status: 'SUCCEEDED' }, { sequence: 1, status: 'NOT_EXECUTED' }]);
      expect((await readAdvancedOrder(id)).units.find(row => row.unitId === retryUnit.unitId)?.status).toBe('DELIVERED');
    } finally {
      release();
      await dispatch.catch(() => undefined);
      provider.mockRestore();
      await prisma.pluginInstall.delete({ where: { slug } });
    }
  });

  it('publishes funding and allocated refund facts only on commit and retries the same events at the subscriber boundary', async () => {
    const pricing = vi.spyOn(CheckoutService, 'priceOrder').mockResolvedValue({
      paymentAccount, paymentAccounts: [{ method: 'fixture', account: paymentAccount }],
      shipping: { id: 'free', providerSlug: 'fixture', label: 'Free', amountMinor: 0 }, unpaidTimeoutMinutes: 30,
      tax: { totalTaxMinor: 0, shippingTaxMinor: 0, pricesIncludeTax: false, lines: [{ lineId: '0', taxMinor: 0 }] },
    });
    const buyer = await createUserWithToken();
    const admin = await createAdminWithToken();
    const product = await createTestProduct({ name: 'Commerce event fixture', stock: 2, price: 10 });
    const slug = `unit-events-${randomUUID().slice(0, 8)}`;
    const types = ['order.funding_ready', 'order.refund_allocated'] as const;
    let restoreDelivery: (() => void) | undefined;
    let quoteId: string | undefined;
    let orderId: string | undefined;
    let paymentId: string | undefined;
    try {
      const installationId = await prisma.$transaction(async tx => {
        await tx.pluginInstall.create({ data: { slug, name: slug, version: '1.0.0', source: 'local-zip', manifestJson: {} } });
        const installation = await tx.pluginInstallation.create({ data: { pluginSlug: slug, instanceKey: 'default', enabled: true } });
        await syncEventSubscriptions(tx, slug, types.map(type => ({ type, version: 1 })));
        return installation.id;
      });
      const received: PluginEvent[] = [];
      const deliver = contractRuntime.deliverInstallationEvent;
      const subscriber = vi.spyOn(contractRuntime, 'deliverInstallationEvent').mockImplementation(async (target, event, signal) => {
        if (target !== installationId) return deliver(target, event, signal);
        received.push(event);
        if (event.attempt === 1) throw new Error('Retry committed commerce fact');
        return null;
      });
      restoreDelivery = () => subscriber.mockRestore();
      const quote = await app.inject({ method: 'POST', url: '/api/v1/checkout/quotes', headers: buyer.authHeader, payload: {
        shippingAddress: address, shippingOptionId: 'fixture:free', paymentMethod: 'fixture',
        source: { type: 'ITEMS', items: [{ productId: product.id, variantId: product.variants[0]!.id, quantity: 1 }] },
      } });
      expect(quote.statusCode, quote.body).toBe(201);
      const quotation = quote.json().data;
      quoteId = quotation.quoteId;
      const confirmed = await app.inject({ method: 'POST', url: '/api/v1/checkout/confirm',
        headers: { ...buyer.authHeader, 'idempotency-key': randomUUID() },
        payload: { quoteId, confirmationDigest: quotation.confirmationDigest } });
      expect(confirmed.statusCode, confirmed.body).toBe(201);
      const id: string = confirmed.json().data.order.id;
      orderId = id;
      const unit = await prisma.fulfillmentUnit.findFirstOrThrow({ where: { orderId: id } });
      const account = await prisma.paymentProviderAccount.upsert({ where: { namespace_merchantAccount_environment: paymentAccount }, update: {}, create: paymentAccount });
      const payment = await prisma.payment.create({ data: { orderId: id, providerKey: account.providerKey, paymentMethod: 'fixture',
        amount: '10.00', currency: 'USD', status: 'PENDING', idempotencyKey: randomUUID() } });
      paymentId = payment.id;
      const eventWhere = (type: typeof types[number]) => ({ aggregateId: id, type });
      const notVisible = async (tx: RefundTx, type: typeof types[number]) => {
        const event = await tx.eventRecord.findFirstOrThrow({ where: eventWhere(type) });
        const delivery = { eventId: event.id, installationId };
        expect(await tx.eventDelivery.count({ where: delivery })).toBe(1);
        expect(await prisma.eventRecord.count({ where: { id: event.id } })).toBe(0);
        expect(await prisma.eventDelivery.count({ where: delivery })).toBe(0);
      };
      const observation = { paymentId: payment.id, providerEventId: randomUUID(), providerPaymentId: randomUUID() };
      await expect(prisma.$transaction(async tx => {
        expect(await recordPaymentSucceeded(observation, tx)).toBe(true);
        await notVisible(tx, types[0]);
        const stockUnit = await prisma.fulfillmentUnit.findUniqueOrThrow({ where: { id: unit.id } });
        expect(stockUnit.status).toBe('WAITING_FUNDS');
        throw new Error('Rollback funding fixture');
      })).rejects.toThrow('Rollback funding fixture');
      expect(await prisma.eventRecord.count({ where: eventWhere(types[0]) })).toBe(0);
      expect(await recordPaymentSucceeded(observation)).toBe(true);
      const capture = await prisma.paymentLedger.findFirstOrThrow({ where: { orderId: id, eventType: 'SUCCEEDED', refundRequired: false } });
      const refundInput = { orderId: id, captureId: capture.id, actorId: admin.user.id, reference: randomUUID(),
        idempotencyKey: randomUUID(), mode: 'PARTIAL' as const, amount: '125', allocations: [
          { kind: 'ITEM_MERCHANDISE' as const, unitId: unit.id, orderItemId: unit.orderItemId, amount: '125' },
        ] };
      const refundAudit = vi.spyOn(paymentService, 'writePaymentAudit').mockImplementationOnce(async tx => {
        await notVisible(tx as RefundTx, types[1]);
        expect(await prisma.refund.count({ where: { orderId: id } })).toBe(0);
        throw new Error('Rollback refund fixture');
      });
      try { await expect(recordOfflineRefund(refundInput)).rejects.toThrow('Rollback refund fixture'); }
      finally { refundAudit.mockRestore(); }
      expect(await prisma.eventRecord.count({ where: eventWhere(types[1]) })).toBe(0);
      const { refund } = await recordOfflineRefund(refundInput);
      const facts = [
        { funding: 'CAPTURED', captureId: capture.id, units: [expect.objectContaining({ unitId: unit.id, merchandiseNetMinor: '1000' })] },
        { captureId: capture.id, refundId: refund.id, unallocatedMinor: '0', allocations: [
          { kind: 'ITEM_MERCHANDISE', unitId: unit.id, orderItemId: unit.orderItemId, amountMinor: '125' },
        ] },
      ];
      await prisma.$executeRaw`UPDATE event_deliveries SET "nextAttemptAt" = statement_timestamp() + interval '1 hour'
        WHERE "installationId" = ${installationId} AND "eventId" IN (SELECT id FROM event_records WHERE "aggregateId" = ${id})`;
      const worker = createWorkerEventDelivery(randomUUID());
      for (const [index, type] of types.entries()) {
        const where = eventWhere(type);
        const event = await prisma.eventRecord.findFirstOrThrow({ where });
        expect(await prisma.eventRecord.count({ where })).toBe(1);
        expect(event.data).toMatchObject({ orderId: id, currency: 'USD', ...facts[index] });
        const delivery = await prisma.eventDelivery.findUniqueOrThrow({ where: { eventId_installationId: { eventId: event.id, installationId } } });
        for (const attempt of [1, 2]) {
          await prisma.$executeRaw`UPDATE event_deliveries SET "nextAttemptAt" = statement_timestamp() - interval '1 second' WHERE id = ${delivery.id}`;
          await worker.runOnce();
          await worker.drain();
          expect(await prisma.eventDelivery.findUniqueOrThrow({ where: { id: delivery.id } }))
            .toMatchObject({ status: attempt === 1 ? 'PENDING' : 'SUCCEEDED', attempts: attempt });
        }
        expect(received.filter(message => message.type === type).map(({ id, attempt, data }) => ({ id, attempt, data })))
          .toEqual([1, 2].map(attempt => ({ id: event.id, attempt, data: event.data })));
      }
    } finally {
      pricing.mockRestore();
      restoreDelivery?.();
      if (orderId) {
        const aggregateIds = paymentId ? [orderId, paymentId] : [orderId];
        await prisma.eventDelivery.deleteMany({ where: { event: { aggregateId: { in: aggregateIds } } } });
        await prisma.eventRecord.deleteMany({ where: { aggregateId: { in: aggregateIds } } });
        await prisma.notification.deleteMany({ where: { relatedId: orderId } });
        await prisma.inventoryAdjustment.deleteMany({ where: { referenceId: orderId } });
        await truncateOrderFixtures();
      }
      if (quoteId) await prisma.checkoutQuote.deleteMany({ where: { id: quoteId } });
      await prisma.product.delete({ where: { id: product.id } });
      await prisma.user.deleteMany({ where: { id: { in: [buyer.user.id, admin.user.id] } } });
      await prisma.pluginInstall.deleteMany({ where: { slug } });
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
