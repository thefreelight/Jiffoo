import { fork, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { listenOnUsablePort } from './helpers/mock-server-port';

let core: Server;
let child: ChildProcess;
let shop: string;
let paid = false;
let categoryFailure = false;
const reads: string[] = [];
const requests: Array<{ path: string; locale: string | null; authorization: string | undefined }> = [];
const orderId = 'cm9abcdefghijklmnopqrstuv';
const product = { id: 'fixture-product', slug: 'fixture', name: 'Fixture catalog item', price: 10, stock: 8, images: [] };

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
