import { randomInt, randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { getTestPrisma } from '../helpers/db';
import { allocatePromotion, releasePromotionReservations, reservePromotions, type PromotionPricing, type PromotionTransaction } from '../../src/core/promotion/service';
import { assertOrderPaymentAccount } from '../../src/core/payment/order-account-policy';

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
    const allocation = [{ lineId: 'line', amountMinor: 1 }];
    const pricing: PromotionPricing = {
      discountMinor: 1, lineDiscounts: { line: 1 }, promotions: [{
        id: promo.id, version: promo.version.toString(), installationId: installation.id,
        generation: installation.protectionGeneration.toString(), allocation, discountMinor: 1,
      }],
    };
    const checkout = (id: string) => db.$transaction(async tx => {
      await tx.order.create({ data: {
        id, orderNumber: `QA-20261228-${randomInt(100000000, 999999999)}`, userId: customer.id, subtotalAmount: '1.00',
        discountAmount: '0.01', totalAmount: '0.99',
      } });
      await reservePromotions(tx as unknown as PromotionTransaction, { orderId: id, buyer, pricing, currency: 'USD' });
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
      await db.promotionRedemption.deleteMany({ where: { promotionId: promo.id } });
      await db.order.deleteMany({ where: { id: { in: orderIds } } });
      await db.promotion.delete({ where: { id: promo.id } });
      await db.pluginInstallation.delete({ where: { id: installation.id } });
      await db.pluginInstall.delete({ where: { slug } });
      await db.user.delete({ where: { id: customer.id } });
    }
  });
});
