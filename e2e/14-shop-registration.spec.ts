import { expect, test as localTest } from './local-requests';
import { finalOwnerPassword, shopLogin, shopLogout, shopAccountAction } from './helpers';
import { captureS4State } from './s4-captures';
import { deliveredLink, visitDeliveredLink, withMailCapture } from './mail-capture';

const email = 'shop-register@e2e.example';
const password = 'ShopRegister123!';

const test = localTest.extend<{ mailCapture: void }>({
  mailCapture: [async ({ request }, use) => {
    await withMailCapture(request, finalOwnerPassword, () => use());
  }, { timeout: 45_000 }],
});

test('register and verify in zh-Hans, then log in from the product page', async ({ page, context, mailCapture: _mailCapture }) => {
  // Two separate 30-second delivery waits; provider setup/cleanup has its own budget.
  test.setTimeout(75_000);
  await page.goto('/zh-Hans/products/e2e-localized-product');
  await shopAccountAction(page, 'zh-Hans', 'register');
  await page.getByLabel('用户名').fill('Shop Registration');
  await page.getByLabel('邮箱').fill(email);
  await page.getByLabel('密码', { exact: true }).fill(password);
  await page.getByRole('button', { name: '注册', exact: true }).click();
  await expect(page).toHaveURL(/\/zh-Hans\/account$/);
  await expect(page.getByRole('heading', { level: 1, name: '我的账户', exact: true })).toBeVisible();
  await expect(page.getByText('您的邮箱尚未验证。')).toBeVisible();
  const firstLink = await deliveredLink('/zh-Hans/verify-email');
  await page.getByRole('button', { name: '重新发送验证邮件' }).click();
  await expect(page.getByRole('status')).toHaveText('请求已收到，请检查收件箱。');
  const link = await deliveredLink('/zh-Hans/verify-email', firstLink);
  expect(link !== firstLink, 'Resending issues a different delivery link').toBe(true);
  expect(new URL(link).pathname).toBe('/zh-Hans/verify-email');
  await visitDeliveredLink(page, link);
  await expect(page.getByRole('heading', { name: '验证邮箱' })).toBeVisible();
  try { await page.reload(); }
  catch { throw new Error('Could not reload the delivered email verification link'); }
  await expect(page.getByRole('heading', { name: '验证邮箱' })).toBeVisible();
  await page.getByRole('button', { name: '验证我的邮箱', exact: true }).click();
  await expect(page.getByRole('heading', { name: '邮箱已验证', exact: true })).toBeVisible();
  await captureS4State(page, 'email-verified');
  await shopAccountAction(page, 'zh-Hans', 'account');
  await expect(page.getByText('您的邮箱尚未验证。')).toHaveCount(0);
  const state = await context.storageState();
  expect(state.origins.flatMap((origin) => origin.localStorage).filter((item) => /token|auth/i.test(item.name))).toEqual([]);
  const cookies = await context.cookies();
  expect(cookies.filter((cookie) => cookie.name === 'shop_access' || cookie.name === 'shop_refresh')).toHaveLength(2);
  expect(cookies.filter((cookie) => cookie.name === 'shop_access' || cookie.name === 'shop_refresh').every((cookie) => cookie.httpOnly)).toBe(true);
  await shopLogout(page, { locale: 'zh-Hans' });
  await page.goto('/zh-Hans/products/e2e-localized-product');
  await shopAccountAction(page, 'zh-Hans', 'login');
  const loginRequest = page.waitForRequest(request => request.url().endsWith('/bff/auth/login') && request.method() === 'POST');
  await shopLogin(page, { locale: 'zh-Hans', email, password, expectedPath: '/zh-Hans/products/e2e-localized-product' });
  expect((await loginRequest).postDataJSON().surface).toBe('storefront');
});
