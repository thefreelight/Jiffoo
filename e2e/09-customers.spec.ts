import { expect, test } from './local-requests';
import { captureS4State } from './s4-captures';
import { customerEmail, login, shopLogin } from './helpers';
import { captureCustomers } from './customer-captures';
import { readFile } from 'node:fs/promises';
import { getTestPrisma, disconnectDatabase } from '../apps/api/tests/helpers/db';
import { formatStoreTimestamp } from '../packages/shared/src/store-time';
import type { Page } from '@playwright/test';

async function searchCustomers(page: Page, search: string, count: number) {
  await page.getByPlaceholder('Search name or email').fill(search);
  await expect(page).toHaveURL(url => url.searchParams.get('search') === (search || null));
  const pagination = page.getByRole('navigation', { name: 'Pagination', exact: true });
  const size = Number(await pagination.getByRole('combobox', { name: 'Rows per page', exact: true }).inputValue());
  await expect(pagination.getByText(`${count ? 1 : 0}\u2013${Math.min(count, size)} of ${count}`, { exact: true })).toBeVisible();
  await expect(page.getByRole('row', { name: /./ })).toHaveCount(Math.min(count, size) + 1);
}

test('customer filters, real order totals, navigation, rename, status, protected deletion and exports', async ({ page, newObservedContext }) => {
  test.setTimeout(180000);
  const db = getTestPrisma();
  const shopContext = await newObservedContext({ baseURL: 'http://127.0.0.1:3003' });
  const shop = await shopContext.newPage();
  let disposableId: string | undefined;
  try {
    const customer = await db.user.findUniqueOrThrow({ where: { email: customerEmail } });
    const orders = await db.order.findMany({ where: { userId: customer.id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] });
    expect(orders, 'The order journey supplies a delivered paid order and a retained cancelled companion').toEqual(
      expect.arrayContaining([
        expect.objectContaining({ orderNumber: expect.stringMatching(/^JF-/), status: 'DELIVERED', paymentStatus: 'PAID' }),
        expect.objectContaining({ orderNumber: expect.stringMatching(/^SHOP-/), status: 'CANCELLED' }),
      ]),
    );
    const paid = orders.filter(order => order.paymentStatus === 'PAID' && !['CANCELLED', 'REFUNDED'].includes(order.status)).reduce((sum, order) => sum + Number(order.totalAmount), 0);
    const settings = await db.systemSettings.findFirstOrThrow();
    const timezone = String((settings.settings as Record<string, unknown>)['localization.timezone'] ?? 'UTC');
    const disposable = await db.user.create({ data: { email: 'b1-empty@e2e.example', username: 'B1 Empty Customer', password: customer.password } }); disposableId = disposable.id;
    await login(page);
    await page.goto('/en/customers');
    await searchCustomers(page, customerEmail, 1);
    const row = page.getByRole('row', { name: /E2E Customer.*customer@e2e.example/ });
    await expect(row.getByText(String(orders.length), { exact: true })).toBeVisible();
    await expect(row.getByText('$' + paid.toFixed(2), { exact: true })).toBeVisible();
    await expect(row.getByRole('cell', { name: 'Last order: ' + formatStoreTimestamp(orders[0].createdAt, timezone), exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Orders', exact: true }).click();
    await expect(page).toHaveURL(/sortBy=orderCount/);
    await page.getByRole('tab', { name: /^Inactive/ }).click();
    await expect(page.getByText('No matching customers', { exact: true })).toBeVisible();
    await page.getByRole('tab', { name: /^All/ }).click();
    await page.getByRole('button', { name: 'Registered', exact: true }).click();
    await page.getByRole('menuitemradio', { name: 'Last 30 days', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove filter: Registered Last 30 days', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Clear all', exact: true }).click();
    await expect(page.getByRole('button', { name: /^Remove filter/ })).toHaveCount(0);
    await searchCustomers(page, customerEmail, 1);
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'More actions: E2E Customer', exact: true }).click();
    await expect(page.getByRole('menuitem', { name: /^Delete customer/ })).toBeDisabled();
    await expect(page.getByText('Has ' + orders.length + ' orders and cannot be deleted. Deactivate instead; orders will be kept.', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    const assertCsv = async (selected: boolean) => {
      const download = page.waitForEvent('download');
      await page.getByRole('button', { name: selected ? 'Export selected' : 'Export', exact: true }).click();
      const file = await (await download).path(); expect(file).toBeTruthy();
      const bytes = await readFile(file!); expect([...bytes.subarray(0, 3)]).toEqual([239, 187, 191]);
      expect(bytes.toString('utf8').split('\r\n')[0]).toBe('\uFEFFName,Email,Status,Email verified,Orders,Paid total,Currency,Last order,Registered');
      expect(bytes.toString('utf8')).toContain(customerEmail);
    };
    await row.getByRole('checkbox', { name: 'Select customer E2E Customer', exact: true }).check();
    await assertCsv(true);
    await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
    await assertCsv(false);
    await captureCustomers(page, 'list');
    await searchCustomers(page, '', await db.user.count({ where: { role: 'USER' } }));
    await expect(page.getByRole('row', { name: /B1 Empty Customer/ })).toBeVisible();
    await page.getByRole('row', { name: /E2E Customer.*customer@e2e.example/ }).click();
    await expect(page.getByRole('heading', { name: 'E2E Customer', exact: true })).toBeVisible();
    const originalDetail = page.url();
    const next = page.getByRole('link', { name: 'Next customer', exact: true }), previous = page.getByRole('link', { name: 'Previous customer', exact: true });
    if (await next.count()) { await next.click(); await page.getByRole('link', { name: 'Previous customer', exact: true }).click(); }
    else { await previous.click(); await page.getByRole('link', { name: 'Next customer', exact: true }).click(); }
    await expect(page).toHaveURL(originalDetail);
    await captureCustomers(page, 'detail');
    const details = page.getByRole('region', { name: 'Details', exact: true });
    await details.getByRole('button', { name: 'Edit', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Edit name', exact: true });
    await dialog.getByLabel('Name', { exact: true }).fill('E2E Customer Renamed');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'E2E Customer Renamed', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'More actions: E2E Customer Renamed', exact: true }).click();
    await page.getByRole('menuitem', { name: /^Deactivate customer/ }).click();
    await expect(page.getByRole('region', { name: 'Inactive', exact: true })).toBeVisible();
    await shop.goto('/en/login');
    await shop.getByLabel('Email').fill(customerEmail); await shop.getByLabel('Password', { exact: true }).fill('CustomerPassword123!');
    await shop.getByRole('button', { name: 'Login', exact: true }).click();
    await expect(shop.getByText('This account is inactive.', { exact: true })).toBeVisible(); await expect(shop).toHaveURL(/\/en\/login/);
    await page.getByRole('button', { name: 'Reactivate', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Inactive', exact: true })).toHaveCount(0);
    await shopLogin(shop, { locale: 'en', email: customerEmail, password: 'CustomerPassword123!', expectedPath: '/en' });
    await details.getByRole('button', { name: 'Edit', exact: true }).click();
    await dialog.getByLabel('Name', { exact: true }).fill('E2E Customer'); await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'E2E Customer', exact: true })).toBeVisible();
    await page.getByRole('link', { name: '← Customers', exact: true }).click();
    await searchCustomers(page, 'b1-empty@e2e.example', 1);
    const empty = page.getByRole('row', { name: /B1 Empty Customer/ }); await expect(empty).toBeVisible();
    await empty.getByRole('button', { name: 'More actions: B1 Empty Customer', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete customer', exact: true }).click();
    await page.getByRole('alertdialog', { name: 'Delete customer', exact: true }).getByRole('button', { name: 'Delete customer', exact: true }).click();
    await expect(page.getByText('No matching customers', { exact: true })).toBeVisible();
    expect(await db.user.findUnique({ where: { id: disposable.id } })).toBeNull(); disposableId = undefined;
    await page.goto('/en/audit-events');
    await page.getByRole('combobox', { name: 'Category', exact: true }).click();
    await page.getByRole('option', { name: 'Administrators and accounts', exact: true }).click();
    const audit = page.getByRole('table', { name: 'Audit log', exact: true });
    await expect(audit.getByRole('row', { name: /Customer deactivated.*E2E Customer Renamed/ })).toBeVisible();
    const renamed = audit.getByRole('row', { name: /Customer renamed/ }).first();
    await renamed.getByRole('button', { name: 'Expand: Customer renamed', exact: true }).click();
    await expect(audit.getByText('E2E Customer Renamed', { exact: true })).toBeVisible();
  } finally {
    if (disposableId) await db.user.deleteMany({ where: { id: disposableId } });
    await db.user.updateMany({ where: { email: customerEmail }, data: { isActive: true, username: 'E2E Customer' } });
    await shopContext.close(); await disconnectDatabase();
  }
});

test('generate a customer reset link immediately, copy it and reset and log in through Shop', async ({ page }) => {
  await page.context().grantPermissions(['clipboard-write']);
  await login(page);
  await page.goto('/en/customers');
  await searchCustomers(page, customerEmail, 1);
  await page.getByRole('row', { name: new RegExp(customerEmail) }).getByRole('link', { name: new RegExp(customerEmail) }).click();
  await page.getByRole('button', { name: 'Generate password reset link', exact: true }).click();
  await expect(page.getByRole('dialog', { name: /./ })).toHaveCount(0);
  const panel = page.getByRole('region', { name: 'Password reset link', exact: true });
  const link = await panel.getByRole('textbox', { name: 'Password reset link', exact: true }).inputValue();
  expect(new URL(link).searchParams.get('token')).toBeTruthy();
  await panel.getByRole('button', { name: 'Copy link', exact: true }).click();
  await expect(panel.getByText('Copied', { exact: true })).toBeVisible();
  await page.getByRole('region', { name: 'Details', exact: true }).getByRole('button', { name: 'Copy email', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Details', exact: true }).getByText('Copied', { exact: true })).toBeVisible();
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Set a new password', exact: true })).toBeVisible();
  await captureS4State(page, 'reset-form');
  await page.getByLabel('New password', { exact: true }).fill('CustomerChanged123!');
  await page.getByLabel('Confirm new password', { exact: true }).fill('CustomerChanged123!');
  await page.getByRole('button', { name: 'Save new password', exact: true }).click();
  await expect(page).toHaveURL(new URL('/en/login', link).href);
  await captureS4State(page, 'reset-success');
  await shopLogin(page, { locale: 'en', email: customerEmail, password: 'CustomerChanged123!', expectedPath: '/en' });
});
