import { captureVisual } from './visual-capture';
import { assertAdminTableViewport } from './admin-presentation-checks';
import { restoreHistoricalOrderInTransaction } from '../apps/api/tests/helpers/numbered-order';
import { assertCurrentDatabase, assertIntegrationE2e, validateDatabaseUrl } from '../apps/api/src/config/test-lane';
import { allocateOrderNumber } from '../apps/api/src/core/order/number';
import { expect, test } from './local-requests';
import { login, ownerEmail } from './helpers';
import { PrismaClient, type OrderItem } from '@prisma/client';
import { mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { captureOverview, chooseOverviewMode } from './overview-captures';
import { captureOrderDetail } from './order-detail-captures';
import Redis from 'ioredis';

async function connectAdminFixtureDatabase() {
  assertIntegrationE2e();
  const databaseUrl = validateDatabaseUrl(process.env.DATABASE_URL_TEST!).toString();
  const db = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  try {
    const [database] = await db.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    assertCurrentDatabase(database.name);
    const expectedSystem = process.env.VERIFY_POSTGRES_SYSTEM_ID;
    if (expectedSystem) {
      const [system] = await db.$queryRaw<Array<{ id: string }>>`SELECT system_identifier::text AS id FROM pg_control_system()`;
      if (system.id !== expectedSystem) throw new Error('Admin E2E fixture database does not match the pinned PostgreSQL system');
    }
    return db;
  } catch (error) {
    await db.$disconnect();
    throw error;
  }
}

async function seedAdminOrderFixture(
  db: PrismaClient,
  order: { id: string; userId: string; status: 'PENDING' | 'PROCESSING'; paymentStatus: 'PENDING' | 'PAID' },
  item: Pick<OrderItem, 'productId' | 'variantId' | 'unitPrice' | 'catalogSnapshot'>,
  reviewProviderKey?: string,
) {
  const quantity = 3;
  const amount = item.unitPrice.mul(quantity);
  await db.$transaction(async tx => {
    const restored = await restoreHistoricalOrderInTransaction(tx, { data: {
      id: order.id, userId: order.userId, status: order.status, paymentStatus: order.paymentStatus,
      currency: 'USD', subtotalAmount: amount, totalAmount: amount, ...await allocateOrderNumber(tx),
    } });
    // The guarded restore handles only the historical order row. Child rows use normal writes.
    await tx.orderItem.create({ data: {
      orderId: restored.id, productId: item.productId, variantId: item.variantId,
      quantity, unitPrice: item.unitPrice, lineTotal: amount, catalogSnapshot: item.catalogSnapshot!,
    } });
    if (reviewProviderKey) {
      await tx.payment.create({ data: {
        orderId: restored.id, paymentMethod: 'manual-payment', providerKey: reviewProviderKey,
        amount, currency: 'USD', status: 'REQUIRES_REVIEW', idempotencyKey: randomUUID(),
      } });
    }
  }, { maxWait: 30_000, timeout: 30_000 });
}

// The direct database write bypasses the API, so the order cache version is never bumped and the
// admin would serve the cached order list and statistics of the state before the write; bumping the
// version invalidates the cached admin order data exactly like an API write does.
async function invalidateAdminOrderCache() {
  const redis = new Redis(process.env.REDIS_URL!);
  try {
    await redis.incr('order:version');
  } finally {
    redis.disconnect();
  }
}
async function chooseMode(page: import('@playwright/test').Page, mode: string) {
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Appearance', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitemradio', { name: mode, exact: true }).click();
}
test('dashboard keeps document within the viewport and scrolls all content inside main', async ({ page }, testInfo) => {
  await login(page, ownerEmail, 'FinalOwnerPassword123!');
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const main = page.getByRole('main');
    await expect(main).toHaveCSS('position', 'relative');
    await expect(main).toHaveCSS('overflow-y', 'auto');
    await expect(main).toHaveCSS('box-sizing', 'border-box');
    const before = await main.boundingBox();
    expect(before?.y).toBe(0); expect(before?.height).toBe(height);
    const image = await page.screenshot({ fullPage: true, animations: 'disabled' });
    expect(image.readUInt32BE(20), 'Document must not have a second vertical scroll range').toBe(height);
    await main.focus(); await page.keyboard.press('Control+End');
    // Keyboard scrolling is animated by the browser; assert the settled geometry.
    await expect.poll(async () => {
      const bounds = await page.getByRole('region', { name: 'Recent orders', exact: true }).boundingBox();
      return bounds!.y + bounds!.height;
    }).toBeLessThanOrEqual(height);
    const recent = await page.getByRole('region', { name: 'Recent orders', exact: true }).boundingBox();
    expect(recent!.y + recent!.height).toBeGreaterThan(0); expect(recent!.y + recent!.height).toBeLessThanOrEqual(height);
    expect(await main.boundingBox()).toEqual(before);
    await testInfo.attach('dashboard-scroll-' + width, { body: JSON.stringify({ viewport: { width, height }, main: before, recent, documentHeight: image.readUInt32BE(20) }), contentType: 'application/json' });
  }
});
test('a reopened authenticated tab restores at its destination without visiting login', async ({ page, context }, testInfo) => {
  await login(page, ownerEmail, 'FinalOwnerPassword123!');
  await page.close();
  const reopened = await context.newPage();
  const evidence: Array<Record<string, unknown>> = [];
  reopened.on('framenavigated', frame => {
    if (frame === reopened.mainFrame()) evidence.push({ type: 'navigation', url: frame.url(), at: Date.now() });
  });
  reopened.on('request', request => {
    const url = new URL(request.url());
    if (/\/auth\/(?:me|refresh)$/.test(url.pathname)) evidence.push({ type: 'auth-request', path: url.pathname, method: request.method(), at: Date.now() });
  });
  reopened.on('response', response => {
    if (response.request().isNavigationRequest()) evidence.push({ type: 'document-response', url: response.url(), status: response.status(), location: response.headers().location ?? null, at: Date.now() });
  });
  try {
    for (const target of ['/en/dashboard', '/']) {
      evidence.length = 0;
      await reopened.goto(target);
      await expect(reopened.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
      await expect(reopened).toHaveURL(/\/en\/dashboard$/);
      await testInfo.attach('restoration-' + (target === '/' ? 'root' : 'dashboard'), { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' });
      expect(evidence.filter(item => item.type === 'navigation').some(item => String(item.url).includes('/auth/login'))).toBe(false);
      expect(evidence.filter(item => item.type === 'document-response').some(item => String(item.location).includes('/auth/login'))).toBe(false);
      expect(evidence.filter(item => item.type === 'auth-request' && item.path === '/api/v1/auth/me')).toHaveLength(1);
      expect(evidence.filter(item => item.type === 'auth-request' && item.path === '/api/v1/auth/refresh')).toHaveLength(0);
    }
  } finally { await reopened.close(); }
});
test('U1b modes and rail persist through SSR reload while mobile navigation stays keyboard accessible', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await login(page, ownerEmail, 'FinalOwnerPassword123!');
  await expect(page.getByRole('main')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  await chooseMode(page, 'Light');
  await expect(page.getByRole('main')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.reload();
  await expect(page.getByRole('main')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await chooseMode(page, 'Dark');
  await expect(page.getByRole('main')).toHaveCSS('background-color', 'rgb(0, 0, 0)');
  const toggle = page.getByRole('button', { name: 'Collapse sidebar', exact: true });
  await toggle.focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Expand sidebar', exact: true })).toHaveAttribute('aria-expanded', 'false');
  await page.reload();
  await expect(page.getByRole('complementary', { name: 'Store navigation', exact: true })).toHaveCSS('width', '56px');
  for (const name of ['Overview', 'Products', 'Orders', 'Notifications', 'Customers', 'Administrators', 'Plugins', 'Themes', 'Settings', 'System Health', 'Audit log', 'Tracking & custom code'])
    await expect(page.getByRole('link', { name, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Store', exact: true })).toHaveCount(0);
  await expect(page.getByRole('separator')).toHaveCount(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open menu', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Store navigation', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Orders', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Store navigation', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Open menu', exact: true }).click();
  await chooseMode(page, 'Light');
  await expect(page.getByRole('dialog', { name: 'Store navigation', exact: true })).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.getByRole('button', { name: 'Close menu', exact: true }).click();
  await expect(page.getByRole('main')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
});

test('U2 Overview shows real attention counts and opens the Orders review deep link', async ({ page }) => {
  const db = await connectAdminFixtureDatabase();
  const ids = ['u2-review-' + randomUUID(), 'u2-to-ship-' + randomUUID()];
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    const user = await db.user.findUniqueOrThrow({ where: { email: 'customer@e2e.example' } });
    const item = await db.orderItem.findFirstOrThrow();
    const provider = await db.paymentProviderAccount.findFirstOrThrow({ where: { namespace: 'jiffoo-manual' } });
    for (const [index, id] of ids.entries()) await seedAdminOrderFixture(db, {
      id, userId: user.id, status: index === 0 ? 'PENDING' : 'PROCESSING', paymentStatus: index === 0 ? 'PENDING' : 'PAID',
    }, item, index === 0 ? provider.providerKey : undefined);
    await invalidateAdminOrderCache();
    const count = await db.order.count({ where: { payments: { some: { status: 'REQUIRES_REVIEW', reviewResolution: null } } } });
    const toShip = await db.order.count({ where: { status: 'PROCESSING', paymentStatus: 'PAID' } });
    await login(page, ownerEmail, 'FinalOwnerPassword123!');
    // The existing dashboard cache expires after 15 seconds; reload rather than mutate it.
    await expect(async () => {
      await page.goto('/en/dashboard');
      await expect(page.getByText(count + ' orders have payments that need manual review', { exact: true })).toBeVisible({ timeout: 2000 });
    }).toPass({ timeout: 20000 });
    await expect(page.getByText(toShip + ' paid orders are waiting to ship', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Orders', exact: true }).getByLabel(count + ' payments awaiting review', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Orders', exact: true }).getByRole('img', { name: count + ' payments awaiting review', exact: true })).toHaveCSS('width', '6px');
    await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    await expect(page.getByRole('table', { name: 'Sales, last 14 days', exact: true }).getByRole('row')).toHaveCount(15);
    await captureOverview(page);
    await page.getByRole('link', { name: 'Review payments', exact: true }).click();
    await expect(page).toHaveURL(/\/en\/orders\?payment=review$/);
    await expect(page.getByRole('button', { name: 'Payment', exact: true })).toContainText('Requires review');
    await expect(page.getByRole('link', { name: 'View order ' + (await db.order.findUniqueOrThrow({ where: { id: ids[0] } })).orderNumber, exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'View order ' + (await db.order.findUniqueOrThrow({ where: { id: ids[1] } })).orderNumber, exact: true })).toHaveCount(0);
    if (process.env.VISUAL_SET) for (const mode of ['Light', 'Dark']) {
      await chooseOverviewMode(page, mode);
      await page.getByRole('heading', { name: 'Orders', exact: true }).click(); await page.keyboard.press('Control+Home');
      await captureVisual(page, { path: 'e2e/visual-results/' + process.env.VISUAL_SET + '/admin-shell/orders-deeplink-' + mode.toLowerCase() + '-1440.png', animations: 'disabled' });
    }
    await page.goto('/en/dashboard');
    await page.getByRole('link', { name: 'View orders', exact: true }).click();
    await expect(page).toHaveURL(/\/en\/orders\?status=PROCESSING&payment=paid$/);
    await expect(page.getByRole('button', { name: 'Payment', exact: true })).toContainText('Paid');
    await expect(page.getByRole('tab', { name: /^Processing/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('link', { name: 'View order ' + (await db.order.findUniqueOrThrow({ where: { id: ids[1] } })).orderNumber, exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await db.payment.deleteMany({ where: { orderId: { in: ids } } });
    await db.orderItem.deleteMany({ where: { orderId: { in: ids } } });
    await db.order.deleteMany({ where: { id: { in: ids } } });
    await db.$disconnect();
  }
});

test('A4 every sidebar group navigates and the account menu opens profile and logs out', async ({ page }) => {
  await login(page, ownerEmail, 'FinalOwnerPassword123!');
  await page.setViewportSize({ width: 1440, height: 900 });
  const navigation = page.getByRole('navigation', { name: 'Store navigation', exact: true });
  expect((await navigation.boundingBox())!.width, 'Navigation fills the shared sidebar').toBeGreaterThan(215);
  for (const group of ['Store', 'Appearance & extensions', 'Management']) {
    const trigger = navigation.getByRole('button', { name: group, exact: true });
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await trigger.click(); await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await trigger.click();
  }
  for (const [name, path] of [
    ['Orders', '/orders'], ['Products', '/products'], ['Categories', '/products/categories'], ['Customers', '/customers'], ['Notifications', '/notifications'],
    ['Themes', '/themes'], ['Plugins', '/plugins'], ['Tracking & custom code', '/storefront-code'],
    ['Administrators', '/staff'], ['Audit log', '/audit-events'], ['Settings', '/settings'], ['System Health', '/system/health'], ['Overview', '/dashboard'],
  ]) {
    await navigation.getByRole('link', { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/en' + path + '(?:\\?.*)?$'));
  }
  for (const name of ['Needs attention', 'Today', 'Sales, last 14 days', 'Recent orders']) await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  const notice = (await page.getByRole('alert', { name: 'Test signing mode', exact: true }).boundingBox())!;
  const heading = (await page.getByRole('heading', { name: 'Overview', exact: true }).boundingBox())!;
  expect(heading.y - notice.y - notice.height, 'The notice leaves exactly 24px before page content').toBe(24);
  await expect(page.getByRole('img', { name: 'Daily paid sales over the last 14 days', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  for (const name of ['My account', 'Appearance', 'Interface language', 'Log out']) await expect(page.getByRole('menuitem', { name, exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'My account', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/profile$/);
  await chooseMode(page, 'System');
  await page.getByRole('button', { name: 'Account menu', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Log out', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/auth\/login$/);
});

test('U1c Orders filters, compact cards and review banner use real data in both modes', async ({ page }) => {
  const db = await connectAdminFixtureDatabase();
  const id = 'u1c-review-' + randomUUID();
  const directory = 'e2e/visual-results/' + process.env.VISUAL_SET + '/admin-shell';
  const capture = Boolean(process.env.VISUAL_SET);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error' && /hydrat/i.test(message.text())) errors.push(message.text()); });
  try {
    await login(page, ownerEmail, 'FinalOwnerPassword123!');
    await page.goto('/en/orders');
    await expect(page.getByRole('heading', { name: 'Orders', exact: true })).toBeVisible();
    if (capture) await mkdir(directory, { recursive: true });
    for (const mode of ['Light', 'Dark']) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await chooseMode(page, mode);
      for (const width of [1440, 1024]) {
        await page.setViewportSize({ width, height: 900 });
        await assertAdminTableViewport(page, 'Orders', page.getByRole('link', { name: /^View order / }).first());
      }
      for (const [width, height] of [[1440, 900], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await expect(page.getByRole('link', { name: /^View order / }).first()).toBeVisible();
        const image = await captureVisual(page, { ...(capture ? { path: directory + '/orders-' + mode.toLowerCase() + '-' + width + '.png' } : {}), fullPage: true, animations: 'disabled' });
        expect(image.readUInt32BE(16)).toBe(width);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole('button', { name: 'Collapse sidebar', exact: true }).click();
      if (capture) await captureVisual(page, { path: directory + '/rail-' + mode.toLowerCase() + '-1440.png', animations: 'disabled' });
      await page.getByRole('button', { name: 'Expand sidebar', exact: true }).click();
    }
    const user = await db.user.findUniqueOrThrow({ where: { email: 'customer@e2e.example' } });
    const item = await db.orderItem.findFirstOrThrow();
    const provider = await db.paymentProviderAccount.findFirstOrThrow({ where: { namespace: 'jiffoo-manual' } });
    await seedAdminOrderFixture(db, { id, userId: user.id, status: 'PENDING', paymentStatus: 'PENDING' }, item, provider.providerKey);
    await invalidateAdminOrderCache();
    await page.reload();
    await expect(page.getByRole('button', { name: 'Review payments', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Review payments', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Payment', exact: true })).toContainText('Requires review');
    await page.getByRole('textbox', { name: 'Search order number or customer email' }).fill(id);
    // The search input applies its value after a delay, and a selection made before the filter lands
    // is dropped together with the filter, so wait for the filtered URL before selecting the rows.
    await expect(page).toHaveURL(new RegExp('search=' + id));
    await expect(page.getByRole('link', { name: 'View order ' + (await db.order.findUniqueOrThrow({ where: { id: id } })).orderNumber, exact: true })).toBeVisible();
    await expect(page.getByText('3 items', { exact: true }).first()).toBeVisible();
    await page.getByRole('checkbox', { name: 'Select all orders on this page', exact: true }).check();
    await page.getByRole('button', { name: 'Select all 1 matching orders', exact: true }).click();
    for (const mode of ['Light', 'Dark']) {
      await page.setViewportSize({ width: 1440, height: 900 }); await chooseMode(page, mode);
      for (const [width, height] of [[1440, 900], [390, 844]]) {
        await page.setViewportSize({ width, height });
        await expect(page.getByRole('button', { name: 'Review payments', exact: true })).toBeVisible();
        const image = await captureVisual(page, { ...(capture ? { path: directory + '/orders-review-' + mode.toLowerCase() + '-' + width + '.png' } : {}), fullPage: true, animations: 'disabled' });
        expect(image.readUInt32BE(16)).toBe(width);
      }
    }
    await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    await page.getByRole('link', { name: 'View order ' + (await db.order.findUniqueOrThrow({ where: { id: id } })).orderNumber, exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/en/orders/' + id + '$'));
    await expect(page.getByRole('heading', { name: /^Order [A-Z]{2,6}-[0-9]{8}-[0-9]{4,}$/ })).toBeVisible();
    test.setTimeout(120000);
    await captureOrderDetail(page, 'review');
    await page.getByRole('button', { name: 'Confirm not charged and close', exact: true }).click();
    const review = page.getByRole('dialog', { name: 'Confirm not charged and close', exact: true });
    await review.getByRole('textbox', { name: 'Evidence reference', exact: true }).fill('u3-not-charged-' + id);
    await review.getByRole('button', { name: 'Confirm not charged and close', exact: true }).click();
    await expect(review).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Confirm payment received', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'More order actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Cancel order', exact: true }).click();
    const cancel = page.getByRole('dialog', { name: 'Cancel order', exact: true });
    await cancel.getByRole('textbox', { name: 'Cancellation reason', exact: true }).fill('U3 confirmed not charged');
    await cancel.getByRole('button', { name: 'Cancel order', exact: true }).click();
    await expect(cancel).toHaveCount(0);
    await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible();
    await captureOrderDetail(page, 'cancelled');
    expect(errors).toEqual([]);
  } finally {
    const payments = await db.payment.findMany({ where: { orderId: id }, select: { id: true } });
    await db.adminAuditEvent.deleteMany({ where: { targetId: { in: payments.map(payment => payment.id) } } });
    await db.notification.deleteMany({ where: { relatedId: id } });
    await db.eventDelivery.deleteMany({ where: { event: { aggregateId: id } } });
    await db.eventRecord.deleteMany({ where: { aggregateId: id } });
    await db.payment.deleteMany({ where: { orderId: id } });
    await db.orderItem.deleteMany({ where: { orderId: id } });
    await db.order.deleteMany({ where: { id } });
    await db.$disconnect();
  }
});
