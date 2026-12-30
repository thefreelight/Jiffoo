import { randomInt, randomUUID } from 'node:crypto';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { syncBuiltinPlugins } from '@/core/admin/extension-installer/builtin-sync';
import * as qualification from '@/core/promotion/qualification';
import { getTestPrisma, truncateOrderFixtures } from '../helpers/db';
import { createAdminWithToken, createUserWithToken } from '../helpers/auth';
import { createTestApp } from '../helpers/create-test-app';
import { confirmQuote, quoteFromItems } from '../helpers/purchase';
import { allocatePromotion, releasePromotionReservations, reservePromotions, type PromotionPricing, type PromotionTransaction } from '../../src/core/promotion/service';
import { assertOrderPaymentAccount } from '../../src/core/payment/order-account-policy';
import { createTestProduct } from '../helpers/fixtures';
import { assertCurrentDatabase } from '../../src/config/test-lane';

describe('Phase 4 promotion and payment safeguards', () => {
  it('allocates minor units exactly with deterministic tie breaks and respects line capacity', () => {
    expect(allocatePromotion(5n, [{ lineId: 'b', capacity: 3n }, { lineId: 'a', capacity: 3n }])).toEqual([
      { lineId: 'a', amountMinor: 3 }, { lineId: 'b', amountMinor: 2 },
    ]);
    expect(allocatePromotion(4n, [{ lineId: 'a', capacity: 1n }, { lineId: 'b', capacity: 4n }])).toEqual([
      { lineId: 'a', amountMinor: 1 }, { lineId: 'b', amountMinor: 3 },
    ]);
  });

  it('rejects a live or changed account for a quoted test order', () => {
    const account = { environment: 'test' as const, namespace: 'test-provider', merchantAccount: 'merchant-a' };
    const order = { classification: 'TEST', checkoutQuoteId: 'quote', checkoutTerms: { paymentAccount: account } };
    expect(() => assertOrderPaymentAccount(order, account)).not.toThrow();
    expect(() => assertOrderPaymentAccount(order, { ...account, environment: 'live' })).toThrow();
    expect(() => assertOrderPaymentAccount(order, { ...account, merchantAccount: 'merchant-b' })).toThrow();
    expect(() => assertOrderPaymentAccount({ ...order, checkoutTerms: null }, account)).toThrow();
  });

  it('serializes the last promotion slot across purchase transactions and makes an abandoned slot reusable', async () => {
    const db = getTestPrisma();
    const slug = `promotion-slot-${randomUUID()}`;
    const customer = await db.user.create({ data: { username: slug, email: `${slug}@example.invalid`, emailVerified: true } });
    await db.pluginInstall.create({ data: { slug, name: slug, version: '1.0.0', source: 'local-zip', manifestJson: {} } });
    const installation = await db.pluginInstallation.create({ data: { pluginSlug: slug, instanceKey: 'default', enabled: true } });
    const promo = await db.promotion.create({ data: {
      installationId: installation.id, ownerKey: slug, campaignRef: 'single-slot', eligibilityRevision: '1',
      code: slug.toUpperCase(), enabled: true, startsAt: new Date(Date.now() - 60_000), currency: 'USD',
      discountKind: 'FIXED', fixedAmount: '0.01', totalLimit: 1,
    } });
    const buyer = { userId: customer.id, emailVerified: true };
    const product = await createTestProduct({ name: 'Promotion slot fixture', price: 1 });
    const variant = product.variants[0]!;
    const allocation = [{ lineId: 'line', amountMinor: 1 }];
    const pricing: PromotionPricing = {
      discountMinor: 1, lineDiscounts: { line: 1 }, promotions: [{
        id: promo.id, version: promo.version.toString(), installationId: installation.id,
        generation: installation.protectionGeneration.toString(), allocation, discountMinor: 1,
        units: [{ lineId: 'line', ordinal: 1, amountMinor: 1 }],
        evidence: { version: 2,
          source: { scope: 'ORDER_ITEM', ownerKey: slug, campaignRef: 'single-slot', promotionVersion: '1', eligibilityRevision: '1' },
          qualification: {}, ruleSnapshot: {} },
      }],
    };
    const checkout = (id: string) => db.$transaction(async tx => {
      await tx.order.create({ data: {
        id, orderNumber: `QA-20261228-${randomInt(100000000, 999999999)}`, userId: customer.id, subtotalAmount: '1.00',
        discountAmount: '0.01', totalAmount: '0.99', advancedOrderVersion: 1,
        checkoutTerms: { version: 2, shippingNetMinor: '0', shippingTaxMinor: '0' },
      } });
      const item = await tx.orderItem.create({ data: {
        orderId: id, productId: product.id, variantId: variant.id, quantity: 1, lineTotal: '1.00', unitPrice: '1.00', discountAmount: '0.01',
        catalogSnapshot: { source: 'order-time', productId: product.id, variantId: variant.id, productName: product.name, variantName: variant.name,
          skuCode: variant.skuCode, variantAttributes: {}, productType: 'digital', productTypeData: {}, productImages: [], productTranslations: {} },
      } });
      const unit = await tx.fulfillmentUnit.create({ data: { orderId: id, orderItemId: item.id, ordinal: 1, kind: 'DIGITAL',
        grossMinor: 100n, merchandiseNetMinor: 99n, discountMinor: 1n, itemTaxMinor: 0n } });
      await reservePromotions(tx as unknown as PromotionTransaction, { orderId: id, buyer, pricing, currency: 'USD',
        resolveUnit: () => ({ orderItemId: item.id, unitId: unit.id }),
      });
      return id;
    });
    const orderIds = [randomUUID(), randomUUID(), randomUUID()];
    try {
      const settled = await Promise.allSettled([checkout(orderIds[0]), checkout(orderIds[1])]);
      const successes = settled.filter(result => result.status === 'fulfilled');
      expect(successes).toHaveLength(1);
      if (successes[0].status !== 'fulfilled') throw new Error('Expected one successful reservation');
      expect(await db.order.count({ where: { id: { in: orderIds } } })).toBe(1);
      await db.$transaction(tx => releasePromotionReservations(tx as unknown as PromotionTransaction, successes[0].value, new Date()));
      await expect(checkout(orderIds[2])).resolves.toBe(orderIds[2]);
      expect(await db.promotionRedemption.count({ where: { promotionId: promo.id, status: 'RESERVED' } })).toBe(1);
    } finally {
      const [identity] = await db.$queryRaw<Array<{ name: string; system: string }>>`
        SELECT current_database() AS name, system_identifier::text AS system FROM pg_control_system()`;
      assertCurrentDatabase(identity?.name);
      if (process.env.VERIFY_POSTGRES_SYSTEM_ID && identity?.system !== process.env.VERIFY_POSTGRES_SYSTEM_ID) throw new Error('Refusing promotion fixture cleanup on an unpinned cluster');
      await db.$executeRaw`TRUNCATE TABLE public.orders CASCADE`;
      await db.promotion.delete({ where: { id: promo.id } });
      await db.pluginInstallation.delete({ where: { id: installation.id } });
      await db.pluginInstall.delete({ where: { slug } });
      await db.user.delete({ where: { id: customer.id } });
      await db.product.delete({ where: { id: product.id } });
    }
  });

  it.each([
    ['ORDER', 'paid', [100n, 100n], 100n],
    ['ORDER_ITEM', 'paid', [150n, 150n], 0n],
    ['FULFILLMENT_UNIT', 'paid', [0n, 300n], 0n],
    ['ORDER', 'zero-total', [1000n, 1000n], 1000n],
  ] as const)('quotes a %s promotion and preserves the allocation through the %s lifecycle', async (scope, funding, firstDiscounts, otherDiscount) => {
    const db = getTestPrisma();
    await syncBuiltinPlugins(path.resolve(process.cwd(), 'builtin-plugins'));
    const app = await createTestApp();
    const slug = `promotion-lifecycle-${randomUUID()}`;
    const buyer = await createUserWithToken({ emailVerified: true });
    const admin = await createAdminWithToken();
    const product = await createTestProduct({ name: 'Selected unit promotion fixture', price: 10, stock: 7 });
    const other = await createTestProduct({ name: 'Other promotion fixture line', price: 10, stock: 7 });
    const variant = product.variants[0]!;
    const otherVariant = other.variants[0]!;
    const zero = funding === 'zero-total';
    const discount = zero ? '30.00' : '3.00';
    await db.pluginInstall.create({ data: { slug, name: slug, version: '1.0.0', source: 'local-zip', manifestJson: {} } });
    const installation = await db.pluginInstallation.create({ data: { pluginSlug: slug, instanceKey: 'default', enabled: true } });
    const offer = await db.promotion.create({ data: {
      installationId: installation.id, ownerKey: slug, campaignRef: 'selected-unit', eligibilityRevision: '1',
      code: slug.toUpperCase(), enabled: true, startsAt: new Date(Date.now() - 60_000), currency: 'USD',
      discountKind: 'FIXED', fixedAmount: discount, totalLimit: 1, scope,
    } });
    const eligibleLine = (lines: readonly { variantId: string; lineId: string }[]) => lines.find(line => line.variantId === variant.id)!.lineId;
    const qualify = vi.spyOn(qualification, 'qualifyPromotion').mockImplementation(async (_slug, input) => ({
      eligibilityRevision: input.eligibilityRevision, eligibleLineIds: [eligibleLine(input.lines)],
    }));
    const qualifyScoped = vi.spyOn(qualification, 'qualifyScopedPromotion').mockImplementation(async (_slug, input) => {
      const lineId = eligibleLine(input.lines);
      return { eligibilityRevision: input.eligibilityRevision, eligibleLineIds: [lineId],
        selectedUnits: scope === 'FULFILLMENT_UNIT' ? [{ lineId, ordinal: 2 }] : [], maxEligibleQuantityBySku: { [variant.id]: 1 } };
    });
    const quoteIds: string[] = [];
    const stock = () => db.productVariant.findUniqueOrThrow({ where: { id: variant.id }, select: { stock: true } });
    const reserve = (orderId: string) => db.promotionRedemption.findUniqueOrThrow({
      where: { orderId_promotionId: { orderId, promotionId: offer.id } },
    });
    const quote = async () => {
      const response = await quoteFromItems(app, buyer.token, {
        items: [{ productId: product.id, variantId: variant.id, quantity: 2 },
          { productId: other.id, variantId: otherVariant.id, quantity: 1 }],
        shippingAddress: { firstName: 'Test', lastName: 'Buyer', phone: '+1-555-0133', addressLine1: '1 Test Lane',
          city: 'Test City', state: 'CA', postalCode: '94016', country: 'US' },
        paymentMethod: 'manual-payment', shippingOptionId: 'free-shipping:free', promotionCodes: [offer.code],
      });
      expect(response.statusCode, response.body).toBe(201);
      const { quoteId, confirmationDigest, totals } = response.json().data;
      quoteIds.push(quoteId);
      expect(totals).toMatchObject({ subtotalMinor: '3000', discountMinor: zero ? '3000' : '300', totalMinor: zero ? '0' : '2700' });
      return { quoteId, confirmationDigest };
    };
    const assertAllocation = async (orderId: string, allocation: unknown) => {
      const items = await db.orderItem.findMany({ where: { orderId }, select: { id: true, variantId: true } });
      const firstItem = items.find(item => item.variantId === variant.id)!;
      const otherItem = items.find(item => item.variantId === otherVariant.id)!;
      const units = await db.fulfillmentUnit.findMany({ where: { orderId }, orderBy: { ordinal: 'asc' } });
      const firstUnits = units.filter(unit => unit.orderItemId === firstItem.id);
      const otherUnit = units.find(unit => unit.orderItemId === otherItem.id)!;
      expect(units).toHaveLength(3);
      expect(firstUnits.map(unit => [unit.ordinal, unit.discountMinor, unit.merchandiseNetMinor])).toEqual(
        firstDiscounts.map((amount, index) => [index + 1, amount, 1000n - amount]));
      expect(otherUnit).toMatchObject({ ordinal: 1, discountMinor: otherDiscount, merchandiseNetMinor: 1000n - otherDiscount });
      const selected = scope === 'ORDER' ? [...firstUnits, otherUnit] : scope === 'ORDER_ITEM' ? firstUnits : [firstUnits[1]!];
      expect(allocation).toMatchObject({ version: 2, source: { scope, promotionVersion: '1', eligibilityRevision: '1' } });
      const { selectedUnits } = allocation as { selectedUnits: unknown[] };
      expect(selectedUnits).toHaveLength(selected.length);
      expect(selectedUnits).toEqual(expect.arrayContaining(selected.map(unit => ({
        orderItemId: unit.orderItemId, unitId: unit.id, amountMinor: unit.discountMinor.toString(),
      }))));
    };
    try {
      const firstQuote = await quote();
      const waitingQuote = zero ? firstQuote : await quote();
      expect(await db.promotionRedemption.count({ where: { promotionId: offer.id } })).toBe(0);
      expect(await stock()).toEqual({ stock: 7 });
      const firstKey = randomUUID();
      const first = await confirmQuote(app, buyer.token, firstQuote, firstKey);
      expect(first.statusCode, first.body).toBe(201);
      const firstOrderId: string = first.json().data.order.id;
      const reserved = await reserve(firstOrderId);
      expect(reserved).toMatchObject({ status: zero ? 'CONSUMED' : 'RESERVED', eligibilityUserId: buyer.user.id,
        captureId: null, resolvedAt: zero ? expect.any(Date) : null });
      expect(reserved.discountAmount.toFixed(2)).toBe(discount);
      await assertAllocation(firstOrderId, reserved.allocation);
      const replay = await confirmQuote(app, buyer.token, firstQuote, firstKey);
      expect(replay.statusCode, replay.body).toBe(200);
      expect(replay.json().data).toMatchObject({ order: { id: firstOrderId }, replayed: true });
      expect(await reserve(firstOrderId)).toEqual(reserved);
      if (zero) {
        expect(replay.json().data.order.paymentStatus).toBe('NOT_REQUIRED');
        expect(await db.paymentLedger.count({ where: { orderId: firstOrderId } })).toBe(0);
        expect(await db.eventRecord.findMany({ where: { type: 'order.funding_ready', aggregateId: firstOrderId }, select: { data: true } }))
          .toEqual([expect.objectContaining({ data: expect.objectContaining({ funding: 'NOT_REQUIRED', captureId: null }) })]);
        return;
      }

      const waitingKey = randomUUID();
      const blocked = await confirmQuote(app, buyer.token, waitingQuote, waitingKey);
      expect(blocked.statusCode, blocked.body).toBe(409);
      expect(blocked.json().error.code).toBe('QUOTE_CHANGED');
      expect(await db.order.count({ where: { checkoutQuoteId: waitingQuote.quoteId } })).toBe(0);
      expect(await db.promotionRedemption.count({ where: { promotionId: offer.id } })).toBe(1);
      expect(await stock()).toEqual({ stock: 5 });

      const cancellation = await app.inject({ method: 'POST', url: `/api/v1/orders/${firstOrderId}/cancel`,
        headers: buyer.authHeader, payload: { cancelReason: 'Customer cancelled before payment' } });
      expect(cancellation.statusCode, cancellation.body).toBe(200);
      const released = await reserve(firstOrderId);
      expect(released).toEqual({ ...reserved, status: 'RELEASED', resolvedAt: expect.any(Date) });
      expect(await stock()).toEqual({ stock: 7 });
      const releasedReplay = await confirmQuote(app, buyer.token, firstQuote, firstKey);
      expect(releasedReplay.statusCode, releasedReplay.body).toBe(200);
      expect(releasedReplay.json().data.order).toMatchObject({ id: firstOrderId, status: 'CANCELLED' });
      expect(await reserve(firstOrderId)).toEqual(released);

      const second = await confirmQuote(app, buyer.token, waitingQuote, waitingKey);
      expect(second.statusCode, second.body).toBe(201);
      const secondOrderId: string = second.json().data.order.id;
      const unpaid = await reserve(secondOrderId);
      expect(unpaid).toMatchObject({ status: 'RESERVED', captureId: null });
      await assertAllocation(secondOrderId, unpaid.allocation);
      const session = await app.inject({ method: 'POST', url: '/api/v1/payments/create-session', headers: buyer.authHeader,
        payload: { orderId: secondOrderId, paymentMethod: 'manual-payment' } });
      expect(session.statusCode, session.body).toBe(200);
      const pay = () => app.inject({ method: 'POST', url: `/api/v1/admin/orders/${secondOrderId}/record-manual-payment`,
        headers: admin.authHeader, payload: { reference: `promotion-payment-${secondOrderId}` } });
      const paid = await pay();
      expect(paid.statusCode, paid.body).toBe(200);
      expect(paid.json().data).toMatchObject({ status: 'PROCESSING', paymentStatus: 'PAID' });
      const captures = () => db.paymentLedger.findMany({ where: { orderId: secondOrderId, eventType: 'SUCCEEDED' } });
      const capture = (await captures())[0]!;
      expect(capture).toMatchObject({ currency: 'USD', refundRequired: false });
      expect(capture.amount.toFixed(2)).toBe('27.00');
      const consumed = await reserve(secondOrderId);
      expect(consumed).toEqual({ ...unpaid, status: 'CONSUMED', captureId: capture.id, resolvedAt: capture.createdAt });
      const paidReplay = await pay();
      expect(paidReplay.statusCode, paidReplay.body).toBe(200);
      expect((await captures()).map(row => row.id)).toEqual([capture.id]);
      expect(await reserve(secondOrderId)).toEqual(consumed);
      expect(await db.promotionRedemption.count({ where: { promotionId: offer.id } })).toBe(2);
      expect(await db.eventRecord.count({ where: { type: 'order.funding_ready', aggregateId: secondOrderId } })).toBe(1);
    } finally {
      qualify.mockRestore();
      qualifyScoped.mockRestore();
      await app.close();
      const orders = await db.order.findMany({ where: { checkoutQuoteId: { in: quoteIds } },
        select: { id: true, payments: { select: { id: true } } } });
      const aggregateIds = orders.flatMap(order => [order.id, ...order.payments.map(payment => payment.id)]);
      await db.eventDelivery.deleteMany({ where: { event: { aggregateId: { in: aggregateIds } } } });
      await db.eventRecord.deleteMany({ where: { aggregateId: { in: aggregateIds } } });
      await db.notification.deleteMany({ where: { recipientUserId: { in: [buyer.user.id, admin.user.id] } } });
      await db.inventoryAdjustment.deleteMany({ where: { referenceId: { in: orders.map(order => order.id) } } });
      await truncateOrderFixtures();
      await db.checkoutQuote.deleteMany({ where: { id: { in: quoteIds } } });
      await db.promotion.delete({ where: { id: offer.id } });
      await db.pluginInstallation.delete({ where: { id: installation.id } });
      await db.pluginInstall.delete({ where: { slug } });
      await db.product.deleteMany({ where: { id: { in: [product.id, other.id] } } });
      await db.user.deleteMany({ where: { id: { in: [buyer.user.id, admin.user.id] } } });
    }
  });
});
