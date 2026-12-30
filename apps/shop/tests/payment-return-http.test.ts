import { fork, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { customerAdvancedOrderProjection, orderPaymentChannels } from 'shared/src/advanced-orders';
import advancedFixtures from '../../../packages/shared/contracts/advanced-order.fixtures.json';
import { listenOnUsablePort } from './helpers/mock-server-port';
import { GUEST_ACCESS_COOKIE, GUEST_SESSION_COOKIE } from '../lib/guest-contract';

let core: Server;
let child: ChildProcess;
let shop: string;
let paid = false;
let categoryFailure = false;
const reads: string[] = [];
const requests: Array<{ path: string; locale: string | null; authorization: string | undefined }> = [];
const orderId = 'cm9abcdefghijklmnopqrstuv';
const accountOrderId = 'cm9abcdefghijklmnopqrstuw';
const guestCheckout = 's'.repeat(43);
const guestAccess = 'a'.repeat(43);
const otherGuestAccess = 'x'.repeat(43);

function isGuestFixtureOwner(cookies: string | undefined, authorization: string | undefined) {
  if (authorization) return false;
  const fields = new Map((cookies ?? '').split(';').map(pair => {
    const [name, value] = pair.trim().split('=');
    return [name, value] as const;
  }));
  const access = fields.get(GUEST_ACCESS_COOKIE), checkout = fields.get(GUEST_SESSION_COOKIE);
  // Model Core's guest credential boundary: malformed supplied proof is an error.
  if ([access, checkout].some(value => value !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(value))) return false;
  return access === guestAccess || checkout === guestCheckout;
}
const product = { id: 'fixture-product', slug: 'fixture', name: 'Fixture catalog item', price: 10, stock: 8, images: [] };
const guestUnit = advancedFixtures.wholeOrderCapture.units[0];
const guestProjection = customerAdvancedOrderProjection.parse({
  orderId, currency: advancedFixtures.wholeOrderCapture.currency, evidence: 'UNIT_LEVEL',
  dimensions: {
    payment: { status: 'PENDING', deadline: '2026-12-29T12:00:00Z' },
    fulfillment: { counts: { UNKNOWN: 1 }, total: 1 },
    logistics: { shipmentCount: 0, shippedUnits: 0, deliveredUnits: 0 },
    refund: { completedMinor: '0', reservedMinor: '0', refundableMinor: '0' },
  },
  units: [{ ...guestUnit, kind: 'DIGITAL', status: 'UNKNOWN', revision: 1, refundableMerchandiseMinor: '0', refundableItemTaxMinor: '0',
    eligibility: { start: false, retry: false, allocateShipment: false } }],
  lines: [{ orderItemId: guestUnit.orderItemId, productId: product.id, variantId: 'guest-variant', quantity: 1, counts: { UNKNOWN: 1 }, unitIds: [guestUnit.unitId] }],
  shipments: [],
  paymentAttempts: [{ id: 'INTERNAL_PAYMENT_ID', method: 'fixture-provider', attemptNumber: 1, status: 'UNKNOWN', expiresAt: null, eligibleForResume: false }],
});
const channelCases = advancedFixtures.orderPaymentChannelCases;
const guestChannels = orderPaymentChannels.parse({
  orderId, currency: guestProjection.currency, deadline: guestProjection.dimensions.payment.deadline,
  channels: [{ pluginSlug: 'fixture-provider', displayName: 'Guest fixture channel', eligible: false, reason: channelCases.expiredSession.recovery.reason }],
  latestAttempt: { paymentId: 'INTERNAL_CHANNEL_ATTEMPT', pluginSlug: 'fixture-provider', attemptNumber: 1, expiresAt: null,
    status: channelCases.expiredSession.status, sessionStatus: channelCases.expiredSession.sessionStatus },
  recovery: channelCases.expiredSession.recovery,
});

beforeAll(async () => {
  core = createServer((request, response) => {
    const url = new URL(request.url!, 'http://core.local');
    const path = url.pathname;
    const authorization = request.headers.authorization;
    const shopper = authorization === 'Bearer fixture-a' ? 'Shopper A' : authorization === 'Bearer fixture-b' ? 'Shopper B' : 'Buyer';
    requests.push({ path, authorization, locale: url.searchParams.get('locale') });
    const send = (data: unknown, status = 200) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ success: status === 200, data }));
    };
    if (path === '/api/v1/store/context') return send({ storeName: 'Payment return fixture', currency: 'USD', timezone: 'UTC', defaultLocale: 'en', supportedLocales: ['en', 'zh-Hans'], logo: null });
    if (path === '/api/v1/store/theme') return send(null);
    if (path === '/api/v1/store/storefront-code') return send({ headCode: '', bodyStartCode: '', bodyEndCode: '', ga4MeasurementId: null, metaPixelId: null, baiduSiteKey: null });
    if (path === '/api/v1/products/categories') {
      if (categoryFailure) {
        response.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': '20' });
        return response.end(JSON.stringify({ error: { code: 'SHOP_TEMPORARILY_UNAVAILABLE' } }));
      }
      return send({ items: authorization ? [{ id: 'category', slug: 'category', name: `${shopper} category` }] : [], page: 1, totalPages: 1 });
    }
    if (path === '/api/v1/products') return send({ items: [product], page: 1, totalPages: 1, total: 1 });
    if (path === '/api/v1/products/by-slug/fixture' || path === '/api/v1/products/fixture-product') return send(product);
    if (path === '/api/v1/plugin-pages') return send([]);
    if (path === '/api/v1/account/profile') return send({ id: 'buyer', username: shopper, email: 'buyer@example.test', locale: 'en', emailVerified: true });
    if (path === '/api/v1/account/addresses') return send({ revision: '0', defaultAddressId: null, items: [] });
    if (path === '/api/v1/cart') {
      return send({ items: authorization ? [{ id: 'line', productId: product.id, variantId: 'variant', productName: `${shopper} cart item`,
        productImage: '', quantity: 1, maxQuantity: 8, price: 10, subtotal: 10, requiresShipping: false }] : [], itemCount: authorization ? 1 : 0, subtotal: authorization ? 10 : 0 });
    }
    if (path === '/api/v1/orders') return send({ items: [], page: 1, totalPages: 1, total: 0 });
    if (path === `/api/v1/payments/orders/${orderId}/channels`) {
      const guest = isGuestFixtureOwner(request.headers.cookie, authorization);
      return guest ? send(guestChannels) : send(null, 404);
    }
    if (path === `/api/v1/payments/orders/${accountOrderId}/channels`) {
      if (authorization !== 'Bearer fixture-a') return send(null, 404);
      return send(orderPaymentChannels.parse({ orderId: accountOrderId, currency: guestProjection.currency, deadline: null,
        channels: [{ pluginSlug: 'account-fixture-provider', displayName: 'Account eligible channel', eligible: true, reason: null }], ...channelCases.beforeAttempt }));
    }
    if (path === `/api/v1/orders/${accountOrderId}` || path === `/api/v1/orders/${accountOrderId}/advanced`) {
      if (authorization !== 'Bearer fixture-a') return send(null, 404);
      if (path.endsWith('/advanced')) return send({ ...guestProjection, orderId: accountOrderId, paymentAttempts: [] });
      return send({ id: accountOrderId, orderNumber: 'JF-ACCOUNT-FIXTURE', status: 'PENDING', paymentStatus: 'PENDING',
        createdAt: '2026-12-29T10:00:00Z', currency: 'USD', subtotalAmount: 10, totalAmount: 10, shippingAmount: 0,
        taxAmount: 0, shipments: [], items: [{ id: guestUnit.orderItemId, productId: product.id, productName: 'Account digital plan', quantity: 1, totalPrice: 10 }] });
    }
    if (path === `/api/v1/orders/${orderId}/guest` || path === `/api/v1/orders/${orderId}/guest/advanced`) {
      if (!isGuestFixtureOwner(request.headers.cookie, authorization)) return send(null, 404);
      if (path.endsWith('/advanced')) return send({ ...guestProjection,
        units: guestProjection.units.map(unit => ({ ...unit, providerDiagnostic: 'INTERNAL_GUEST_MARKER' })),
      });
      return send({ id: orderId, orderNumber: 'JF-GUEST-FIXTURE', status: 'PENDING', paymentStatus: 'PENDING', currency: 'USD',
        totalAmount: 10, shippingAmount: 0, taxAmount: 0, shipments: [],
        items: [{ id: guestUnit.orderItemId, productId: product.id, productName: 'Guest digital plan', quantity: 1, totalPrice: 10 }] });
    }
    if (path === '/api/v1/payments/verify/payment-reference') {
      reads.push('verify'); paid = true;
      return send({ status: 'paid', orderId });
    }
    if (path === `/api/v1/orders/${orderId}`) {
      reads.push(paid ? 'paid' : 'pending');
      return send({ id: orderId, orderNumber: 'JF-20261022-0001', status: paid ? 'PROCESSING' : 'PENDING',
        paymentStatus: paid ? 'PAID' : 'PENDING', paymentAttemptState: paid ? 'SUCCEEDED' : 'PENDING', paymentId: 'payment-reference',
        currency: 'USD', totalAmount: 10, shippingAmount: 0, taxAmount: 0, items: [],
        pluginReturnTarget: { path: '/apps/return-proof/studio', title: { en: 'Studio', 'zh-Hans': 'Studio', 'zh-Hant': 'Studio' } } });
    }
    send(null, 404);
  });
  const corePort = await listenOnUsablePort(core);
  child = fork(fileURLToPath(new URL('./helpers/availability-shop-child.mjs', import.meta.url)), [], {
    cwd: fileURLToPath(new URL('..', import.meta.url)), stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...process.env, NODE_ENV: 'production', API_SERVICE_URL: `http://127.0.0.1:${corePort}`, STOREFRONT_URL: 'http://127.0.0.1:3003' },
  });
  child.stdout!.on('data', data => process.stdout.write(data)); child.stderr!.on('data', data => process.stderr.write(data));
  const ready = await Promise.race([once(child, 'message'), once(child, 'exit').then(([code]) => { throw new Error(`Shop exited ${code}`); })]);
  shop = `http://127.0.0.1:${(ready[0] as { port: number }).port}`;
}, 120000);

afterAll(async () => {
  if (child?.connected) { const exited = once(child, 'exit'); child.send('stop'); await exited; }
  if (core) { core.closeAllConnections(); await new Promise<void>(resolve => core.close(() => resolve())); }
}, 60000);

it('renders the newly verified paid order and plugin return link in the first HTTP response without client polling', async () => {
  const response = await fetch(`${shop}/en/checkout/return?order=${orderId}`, { headers: { Cookie: 'shop_access=fixture-customer' } });
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(reads).toEqual(['pending', 'verify', 'paid']);
  expect(html).toMatch(/<h1[^>]*>Order placed, payment successful<\/h1>/);
  expect(html).toContain('href="/en/apps/return-proof/studio"');
  expect(html).not.toMatch(/<h1[^>]*>Confirming payment<\/h1>/);
  // The budget covers the real HTTP round trip against the real Shop and the real API,
  // matching the neighbouring real HTTP suites.
}, 180000);

it('renders the guest advanced projection only with guest ownership and strips provider diagnostics', async () => {
  const url = `${shop}/en/guest-order/${orderId}`;
  const [owner, ownerWithStaleCookie, visitor] = await Promise.all([
    fetch(url, { headers: { Cookie: `${GUEST_ACCESS_COOKIE}=${guestAccess}; shop_access=fixture-a` } }),
    fetch(url, { headers: { Cookie: `${GUEST_SESSION_COOKIE}=${guestCheckout}; ${GUEST_ACCESS_COOKIE}=fixture-guest` } }),
    fetch(url, { headers: { Cookie: `${GUEST_ACCESS_COOKIE}=${otherGuestAccess}; shop_access=fixture-a` } }),
  ]);
  expect(owner.status).toBe(200);
  expect(ownerWithStaleCookie.status).toBe(200);
  expect(await ownerWithStaleCookie.text()).toContain('Guest digital plan');
  expect(visitor.status).toBe(404);
  expect(owner.headers.get('Cache-Control')).toContain('no-store');
  const owned = await owner.text();
  expect(owned).toContain('Guest digital plan');
  expect(owned).toContain('Delivery status unconfirmed');
  expect(owned.replace(/<!--.*?-->/g, '')).toContain('Discount $1.01');
  expect(owned).toContain('Check previous payment');
  expect(owned).toContain('Guest fixture channel');
  expect(owned).not.toContain('Pay with selected channel');
  expect(owned).not.toMatch(/INTERNAL_GUEST_MARKER|INTERNAL_PAYMENT_ID|INTERNAL_CHANNEL_ATTEMPT/);
  expect(await visitor.text()).not.toMatch(/Guest digital plan|JF-GUEST-FIXTURE|Guest fixture channel/);
}, 180000);

it('renders an order-scoped eligible channel only for the signed-in owner', async () => {
  const url = `${shop}/en/account/orders/${accountOrderId}`;
  const [owner, visitor] = await Promise.all([
    fetch(url, { headers: { Cookie: 'shop_access=fixture-a' } }),
    fetch(url, { headers: { Cookie: 'shop_access=fixture-b' } }),
  ]);
  expect(owner.status).toBe(200);
  expect(owner.headers.get('Cache-Control')).toContain('no-store');
  const owned = await owner.text();
  expect(owned).toContain('Account eligible channel');
  expect(owned).toContain('Pay with selected channel');
  expect(await visitor.text()).not.toMatch(/Account eligible channel|JF-ACCOUNT-FIXTURE/);
  expect(requests.filter(row => row.path === `/api/v1/payments/orders/${accountOrderId}/channels`).map(row => row.authorization)).toEqual(['Bearer fixture-a']);
}, 180000);

it('deduplicates shell and page reads within the request and preserves guest, locale and account isolation', async () => {
  requests.length = 0;
  const render = async (path: string, token?: string) => {
    const response = await fetch(`${shop}${path}`, { headers: token ? { Cookie: `shop_access=${token}` } : {} });
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    return response.text();
  };
  const [en, zh, guest] = await Promise.all([
    render('/en/products', 'fixture-a'),
    render('/zh-Hans/products', 'fixture-b'),
    render('/en/products/fixture'),
  ]);
  expect(en).toContain('Shopper A category');
  expect(en).not.toContain('Shopper B category');
  expect(zh).toContain('Shopper B category');
  expect(zh).not.toContain('Shopper A category');
  expect(guest).toContain(product.name);
  expect(guest).not.toMatch(/Shopper [AB] category/);
  for (const path of ['/api/v1/store/theme', '/api/v1/products/categories']) {
    const matches = requests.filter((row) => row.path === path);
    expect(matches).toHaveLength(3);
    expect(matches).toEqual(expect.arrayContaining([
      { path, locale: 'en', authorization: 'Bearer fixture-a' },
      { path, locale: 'zh-Hans', authorization: 'Bearer fixture-b' },
      { path, locale: 'en', authorization: undefined },
    ]));
  }
  await render('/en/products', 'fixture-a');
  expect(requests.filter((row) => row.path === '/api/v1/store/theme' && row.authorization === 'Bearer fixture-a')).toHaveLength(2);
}, 180000);

it.each(['/en/cart', '/en/checkout'])('reads a fresh profile and cart once for %s', async (path) => {
  requests.length = 0;
  const response = await fetch(`${shop}${path}`, { headers: { Cookie: 'shop_access=fixture-a' } });
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toContain('no-store');
  expect(await response.text()).toContain('Shopper A cart item');
  expect(requests.filter((row) => row.path === '/api/v1/account/profile')).toHaveLength(1);
  expect(requests.filter((row) => row.path === '/api/v1/cart')).toHaveLength(1);
  expect(requests.filter((row) => row.path === '/api/v1/orders')).toHaveLength(0);
  expect(requests.filter((row) => row.path === '/api/v1/account/addresses')).toHaveLength(path.endsWith('/checkout') ? 1 : 0);
}, 180000);

it('keeps retry and no-store behavior when a shared catalog read fails', async () => {
  categoryFailure = true;
  try {
    const response = await fetch(`${shop}/en/products`);
    expect(response.status).toBe(503);
    expect(new URL(response.url).pathname).toBe('/availability');
    expect(response.headers.get('Cache-Control')).toContain('no-store');
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);
  } finally {
    categoryFailure = false;
  }
}, 180000);
