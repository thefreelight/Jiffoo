import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '@/config/env';
import { createTestApp } from '../helpers/create-test-app';
import { createUserWithToken } from '../helpers/auth';
import { getTestPrisma } from '../helpers/db';
import { restoreHistoricalOrder } from '../helpers/numbered-order';

const db = getTestPrisma();
const source = () => randomBytes(32).toString('base64url');
const hash = (token: string) => createHash('sha256').update(token).digest();
const orderNumber = 'JF-20991231-8429';
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const origin = new URL(env.STOREFRONT_URL).origin;
const postal = { firstName: 'Test', lastName: 'Buyer', addressLine1: '1 Test Street', city: 'Test City', country: 'US' };

describe('Phase 4 guest identity and address books', () => {
  let app: FastifyInstance;
  let buyer: Awaited<ReturnType<typeof createUserWithToken>>;
  let stranger: Awaited<ReturnType<typeof createUserWithToken>>;
  let oldGuestSetting: boolean;

  beforeAll(async () => {
    app = await createTestApp();
    buyer = await createUserWithToken();
    stranger = await createUserWithToken();
    await db.user.update({ where: { id: buyer.user.id }, data: { emailVerified: true } });
    oldGuestSetting = (await db.systemSettings.findUnique({ where: { id: 'system' } }))?.guestCheckoutEnabled ?? false;
    await db.systemSettings.upsert({
      where: { id: 'system' }, create: { id: 'system', guestCheckoutEnabled: true }, update: { guestCheckoutEnabled: true },
    });
  });

  afterAll(async () => {
    const order = await db.order.findUnique({ where: { orderNumber } });
    if (order) {
      await db.notification.deleteMany({ where: { relatedId: order.id } });
      await db.guestOrderCredential.deleteMany({ where: { orderId: order.id } });
      await db.order.delete({ where: { id: order.id } });
      if (order.checkoutQuoteId) await db.checkoutQuote.delete({ where: { id: order.checkoutQuoteId } });
      if (order.guestPrincipalId) await db.checkoutGuestPrincipal.delete({ where: { id: order.guestPrincipalId } });
    }
    await db.customerAddressBook.deleteMany({ where: { userId: { in: [buyer?.user?.id, stranger?.user?.id].filter(Boolean) } } });
    if (buyer && stranger) await db.user.deleteMany({ where: { id: { in: [buyer.user.id, stranger.user.id] } } });
    await db.systemSettings.update({ where: { id: 'system' }, data: { guestCheckoutEnabled: oldGuestSetting } });
    await app.close();
  });

  it('uses an HttpOnly browser credential without returning it and rejects another browser origin', async () => {
    const url = '/api/v1/checkout/guest/sessions';
    const blocked = await app.inject({ method: 'POST', url, headers: { origin: 'https://unrelated.invalid' }, payload: {} });
    expect(blocked.statusCode).toBe(403);
    const issued = await app.inject({ method: 'POST', url, headers: { origin }, payload: {} });
    expect(issued.statusCode).toBe(201);
    expect(issued.json().data.token).toBeUndefined();
    const cookie = String(issued.headers['set-cookie']);
    expect(cookie).toMatch(/^jiffoo_guest_checkout=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax;/);
    const token = cookie.split(';')[0].split('=')[1];
    try {
      const cart = await app.inject({ method: 'GET', url: '/api/v1/cart/', headers: { cookie: cookie.split(';')[0] } });
      expect(cart.statusCode).toBe(200);
      expect(cart.json().data).toMatchObject({ userId: null, revision: '0' });
    } finally {
      await db.checkoutGuestPrincipal.deleteMany({ where: { sessionDigest: hash(token) } });
    }
  });

  it('serializes address writes, rejects a different owner, and leaves no default when it is deleted', async () => {
    const url = '/api/v1/account/addresses';
    const missing = await app.inject({ method: 'POST', url, headers: auth(buyer.token), payload: postal });
    expect(missing.statusCode).toBe(428);
    const firstWrite = { method: 'POST', url, headers: { ...auth(buyer.token), 'if-match': '"0"' }, payload: postal } as const;
    const concurrent = await Promise.all([app.inject(firstWrite), app.inject(firstWrite)]);
    expect(concurrent.map(result => result.statusCode).sort()).toEqual([201, 412]);
    const created = concurrent.find(result => result.statusCode === 201)!.json().data;
    expect(created.defaultAddressId).toBeNull();
    const addressId = created.items[0].id;
    const foreignEdit = await app.inject({ method: 'PATCH', url: `${url}/${addressId}`, headers: { ...auth(stranger.token), 'if-match': '"0"' }, payload: { city: 'Wrong' } });
    expect(foreignEdit.statusCode).toBe(404);
    const set = await app.inject({ method: 'PUT', url: `${url}/${addressId}/default`, headers: { ...auth(buyer.token), 'if-match': '"1"' } });
    expect(set.statusCode).toBe(200);
    expect(set.json().data.defaultAddressId).toBe(addressId);
    const remove = await app.inject({ method: 'DELETE', url: `${url}/${addressId}`, headers: { ...auth(buyer.token), 'if-match': '"2"' } });
    expect(remove.statusCode).toBe(200);
    expect(remove.json().data.defaultAddressId).toBeNull();
  });

  it('binds claim to the verified email and revokes order access even when the guest session remains valid', async () => {
    const session = source(), claim = source(), access = source();
    const guest = await db.checkoutGuestPrincipal.create({ data: { sessionDigest: hash(session), expiresAt: new Date(Date.now() + 600_000) } });
    const quote = await db.checkoutQuote.create({ data: {
      guestPrincipalId: guest.id, source: 'ITEMS', confirmationDigest: hash(source()), expiresAt: new Date(Date.now() + 600_000),
    } });
    const order = await restoreHistoricalOrder(db, { data: {
      orderNumber, guestPrincipalId: guest.id, checkoutQuoteId: quote.id, checkoutTerms: {},
      purchasePrincipalKey: `guest:${guest.id}`, idempotencyKey: 'phase4-identity-claim', idempotencyFingerprint: 'claim-fixture',
      customerEmail: buyer.user.email, subtotalAmount: 10, totalAmount: 10,
    } });
    await db.guestOrderCredential.create({ data: { orderId: order.id, purpose: 'CLAIM', digest: hash(claim), expiresAt: new Date(Date.now() + 60_000) } });
    await db.guestOrderCredential.create({ data: { orderId: order.id, purpose: 'ACCESS', digest: hash(access), expiresAt: new Date(Date.now() + 60_000) } });
    const url = `/api/v1/orders/${order.id}`;
    const guestRead = () => app.inject({ method: 'GET', url: `${url}/guest`, headers: { 'x-checkout-guest': session } });
    const advancedRead = (headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: `${url}/guest/advanced`, headers });
    const attempt = (token: string, claimToken: string) => app.inject({ method: 'POST', url: `${url}/claim`, headers: auth(token), payload: { token: claimToken } });
    expect((await guestRead()).statusCode).toBe(200);
    expect((await advancedRead()).statusCode).toBe(401);
    expect((await advancedRead({ 'x-checkout-guest': source() })).statusCode).toBe(404);
    const advanced = await advancedRead({ 'x-checkout-guest': session });
    expect(advanced.statusCode, advanced.body).toBe(200);
    expect(advanced.headers['cache-control']).toBe('private, no-store');
    expect(advanced.json().data).toMatchObject({ orderId: order.id, evidence: 'HISTORICAL', units: [] });
    expect(advanced.json().data.dimensions).not.toHaveProperty('commission');
    expect((await advancedRead({ 'x-checkout-guest-access': access })).statusCode).toBe(200);
    const paymentChannels = (headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: `/api/v1/payments/orders/${order.id}/channels`, headers });
    expect((await paymentChannels()).statusCode).toBe(401);
    expect((await paymentChannels({ 'x-checkout-guest': source() })).statusCode).toBe(404);
    expect((await paymentChannels({ 'x-checkout-guest-access': access })).json().data).toMatchObject({ orderId: order.id, latestAttempt: null });
    expect((await attempt(stranger.token, claim)).statusCode).toBe(404);
    const result = await Promise.all([attempt(buyer.token, claim), attempt(buyer.token, claim)]);
    expect(result.map(response => response.statusCode)).toEqual([200, 200]);
    expect((await guestRead()).statusCode).toBe(404);
    expect((await advancedRead({ 'x-checkout-guest': session })).statusCode).toBe(404);
    expect((await advancedRead({ 'x-checkout-guest-access': access })).statusCode).toBe(404);
    expect((await paymentChannels({ 'x-checkout-guest-access': access })).statusCode).toBe(404);
    expect((await attempt(buyer.token, source())).statusCode).toBe(404);
    expect(await db.order.findUnique({ where: { id: order.id } })).toMatchObject({ userId: buyer.user.id, customerEmail: buyer.user.email });
    expect(await db.guestOrderCredential.count({ where: { orderId: order.id, usedAt: { not: null } } })).toBe(1);
  });
});
