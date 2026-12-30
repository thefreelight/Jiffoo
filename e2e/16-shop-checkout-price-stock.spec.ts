import { expect, test } from './local-requests';
import { login, ownerEmail } from './helpers';
import { captureS4State } from './s4-captures';

test('stock limit and changed price require a fresh checkout confirmation', async ({ page, newObservedContext }) => {
  test.setTimeout(120_000);
  await login(page, ownerEmail, 'FinalOwnerPassword123!');
  await page.goto('/en/products/create');
  await page.getByLabel('Name', { exact: true }).first().fill('Price Change Product');
  await page.getByRole('textbox', { name: /^Variant name:/ }).first().fill('Standard');
  await page.getByRole('textbox', { name: /^SKU:/ }).first().fill('E2E-PRICE-001');
  await page.getByRole('spinbutton', { name: /^Price:/ }).first().fill('10.00');
  await page.getByRole('spinbutton', { name: /^Stock:/ }).first().fill('6');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/products\/[^/]+\/edit$/);
  await page.getByRole('link', { name: '← Products', exact: true }).click();
  await page.getByRole('link', { name: 'Price Change Product' }).click();
  await expect(page.getByLabel('Name', { exact: true }).first()).toHaveValue('Price Change Product');

  const shopContext = await newObservedContext({ baseURL: 'http://127.0.0.1:3003' });
  const shop = await shopContext.newPage();
  try {
    await shop.goto('/en/register');
    await shop.getByLabel('Username').fill('Price Buyer');
    await shop.getByLabel('Email').fill('price-change@e2e.example');
    await shop.getByLabel('Password', { exact: true }).fill('PriceBuyerPassword123!');
    await shop.getByRole('button', { name: 'Create account' }).click();
    await expect(shop).toHaveURL(/\/en\/account$/);
    await shop.goto('/en/products');
    await shop.getByRole('searchbox', { name: 'Search products' }).fill('Price Change Product');
    await shop.getByRole('button', { name: 'Search', exact: true }).click();
    await shop.getByRole('link', { name: /Price Change Product/ }).click();
    await expect(shop.getByLabel('Quantity', { exact: true })).toHaveAttribute('max', '6');
    await shop.getByLabel('Quantity', { exact: true }).fill('3');
    await expect(shop.getByLabel('Quantity', { exact: true })).toHaveValue('3');

    await page.getByRole('spinbutton', { name: /^Stock:/ }).first().fill('2');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Product saved.', { exact: true })).toHaveCount(1);
    await expect(shop.getByLabel('Quantity', { exact: true })).toHaveValue('3');
    await shop.getByRole('button', { name: 'Add to cart' }).click();
    await expect(shop.getByText('Available quantity: 2', { exact: true })).toHaveText('Available quantity: 2');
    await shop.getByLabel('Quantity', { exact: true }).fill('1');
    await shop.getByRole('button', { name: 'Add to cart' }).click();
    await shop.getByRole('dialog', { name: /^Cart/ }).getByRole('link', { name: 'View cart', exact: true }).click();
    await expect(shop).toHaveURL(/\/en\/cart$/);
    await shop.getByRole('spinbutton', { name: 'Quantity Price Change Product', exact: true }).fill('2');
    await expect(shop.getByRole('link', { name: 'Checkout', exact: true })).toBeVisible();
    await page.getByRole('spinbutton', { name: /^Stock:/ }).first().fill('1');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Product saved.', { exact: true })).toBeVisible();
    await shop.reload();
    await expect(shop.getByRole('button', { name: 'Checkout', exact: true })).toBeDisabled();
    await expect(shop.getByRole('main', { name: '' }).getByRole('alert', { name: '' })).toContainText('only 1 left');
    await captureS4State(shop, 'cart-stock');
    await shop.getByRole('button', { name: 'Decrease Price Change Product', exact: true }).click();
    await expect(shop.getByRole('link', { name: 'Checkout', exact: true })).toBeVisible();
    await captureS4State(shop, 'cart-lines');
    await shop.getByRole('link', { name: 'Checkout', exact: true }).click();
    await captureS4State(shop, 'checkout-address');
    await shop.getByRole('button', { name: 'Get shipping options', exact: true }).click();
    await expect(shop.getByLabel('Last name', { exact: true })).toBeFocused();
    await expect(shop.getByRole('main', { name: '' }).getByRole('alert', { name: '' }).first()).toHaveText('This field is required.');
    await captureS4State(shop, 'checkout-validation');
    await shop.getByLabel('First name').fill('Price');
    await shop.getByLabel('Last name').fill('Buyer');
    await shop.getByLabel('Phone').fill('+1-555-0199');
    await shop.getByLabel('Address line 1').fill('2 Price Road');
    await shop.getByRole('textbox', { name: 'City', exact: true }).fill('San Francisco');
    await shop.getByLabel('State / province').fill('CA');
    await shop.getByLabel('Postal code').fill('94105');
    await shop.getByRole('combobox', { name: 'Country', exact: true }).selectOption({ label: 'United States' });
    await shop.getByRole('button', { name: 'Get shipping options' }).click();
    await shop.getByRole('radio', { name: /Free shipping/i }).check();
    await expect(shop.getByRole('status', { name: 'Total $10.00' })).toBeVisible();
    await expect(shop.getByText('Tax (Tax added)', { exact: true }).filter({ visible: true })).toBeVisible();
    await shop.getByRole('radio', { name: 'Manual payment' }).check();
    await captureS4State(shop, 'checkout-ready');

    const paymentStarts: string[] = [];
    shop.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/bff/payments/create-session') {
        paymentStarts.push(request.url());
      }
    });
    const review = shop.getByRole('region', { name: 'Review purchase', exact: true });
    await shop.getByRole('button', { name: 'Review purchase', exact: true }).click();
    const oldAmount = review.getByRole('button', { name: 'Pay $10.00', exact: true });
    await expect(oldAmount).toBeVisible();
    expect(paymentStarts).toHaveLength(0);

    await page.getByRole('spinbutton', { name: /^Price:/ }).first().fill('15.00');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText('Unsaved changes', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Product saved.', { exact: true })).toHaveCount(1);

    const rejectedConfirmation = shop.waitForResponse(response =>
      response.request().method() === 'POST' && new URL(response.url()).pathname === '/bff/checkout/confirm');
    await oldAmount.click();
    const rejected = await rejectedConfirmation;
    expect(rejected.status()).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: { code: 'QUOTE_CHANGED' } });
    await expect(review.getByRole('alert')).toHaveText('Price changed. Review the new total and confirm again.');
    await expect(oldAmount).toHaveCount(0);
    expect(paymentStarts).toHaveLength(0);
    await review.getByRole('button', { name: 'Refresh quote', exact: true }).click();
    await expect(shop.getByRole('main').getByRole('alert')).toHaveText('Price changed. Review the new total and confirm again.');
    await shop.getByRole('button', { name: 'Get shipping options', exact: true }).click();
    await shop.getByRole('radio', { name: /Free shipping/i }).check();
    await expect(shop.getByRole('status', { name: 'Total $15.00' })).toBeVisible();
    await shop.getByRole('radio', { name: 'Manual payment', exact: true }).check();
    await shop.getByRole('button', { name: 'Review purchase', exact: true }).click();
    const newAmount = review.getByRole('button', { name: 'Pay $15.00', exact: true });
    await expect(newAmount).toBeVisible();
    await captureS4State(shop, 'checkout-changed');
    expect(paymentStarts).toHaveLength(0);
    await newAmount.click();
    await expect(shop).toHaveURL(/\/en\/checkout\/complete\?order=/);
    expect(paymentStarts).toHaveLength(1);
    await expect(shop.getByRole('heading', { name: 'Payment instructions' })).toBeVisible();
    await expect(shop.getByText('Pay manually.')).toBeVisible();
  } finally {
    await shopContext.close();
  }
});
