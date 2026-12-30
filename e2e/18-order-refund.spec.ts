import { expect, test } from './local-requests';
import { login, ownerEmail } from './helpers';

test('record partial and full offline refunds without restocking, then notify the customer', async ({ page, newObservedContext }) => {
  test.setTimeout(90000);
  await login(page, ownerEmail, 'FinalOwnerPassword123!');
  await page.goto('/en/products/create');
  await page.getByLabel('Name', { exact: true }).first().fill('Refund Flow Product');
  await page.getByRole('textbox', { name: /^Variant name:/ }).first().fill('Standard');
  await page.getByRole('textbox', { name: /^SKU:/ }).first().fill('E2E-REFUND-018');
  await page.getByRole('spinbutton', { name: /^Price:/ }).first().fill('18.00');
  await page.getByRole('spinbutton', { name: /^Stock:/ }).first().fill('3');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/products\/[^/]+\/edit$/);
  await page.getByRole('link', { name: '← Products', exact: true }).click();
  await page.getByRole('link', { name: 'Refund Flow Product' }).click();
  await expect(page.getByRole('spinbutton', { name: /^Stock:/ }).first()).toHaveValue('3');
  const productUrl = page.url();

  const shopContext = await newObservedContext({ baseURL: 'http://127.0.0.1:3003' });
  const shop = await shopContext.newPage();
  try {
    await shop.goto('/en/register');
    await shop.getByLabel('Username').fill('Refund Buyer');
    await shop.getByLabel('Email').fill('refund-buyer@e2e.example');
    await shop.getByLabel('Password', { exact: true }).fill('RefundBuyerPassword123!');
    await shop.getByRole('button', { name: 'Create account' }).click();
    await expect(shop).toHaveURL(/\/en\/account$/);
    await shop.goto('/en/products');
    await shop.getByRole('searchbox', { name: 'Search products' }).fill('Refund Flow Product');
    await shop.getByRole('button', { name: 'Search', exact: true }).click();
    await shop.getByRole('link', { name: /Refund Flow Product/ }).click();
    await shop.getByRole('button', { name: 'Add to cart' }).click();
    await shop.getByRole('link', { name: 'Checkout', exact: true }).click();
    await shop.getByLabel('First name').fill('Refund');
    await shop.getByLabel('Last name').fill('Buyer');
    await shop.getByLabel('Phone').fill('+1-555-0118');
    await shop.getByLabel('Address line 1').fill('18 Refund Street');
    await shop.getByRole('textbox', { name: 'City', exact: true }).fill('San Francisco');
    await shop.getByLabel('State / province').fill('CA');
    await shop.getByLabel('Postal code').fill('94105');
    await shop.getByRole('combobox', { name: 'Country', exact: true }).selectOption({ label: 'United States' });
    await shop.getByRole('button', { name: 'Get shipping options' }).click();
    await shop.getByRole('radio', { name: /Free shipping/i }).check();
    await shop.getByRole('radio', { name: 'Manual payment' }).check();
    await shop.getByRole('button', { name: 'Review purchase', exact: true }).click();
    await shop.getByRole('region', { name: 'Review purchase', exact: true }).getByRole('button', { name: /^Pay / }).click();
    await expect(shop).toHaveURL(/\/en\/checkout\/complete\?order=/);
    const id = new URL(shop.url()).searchParams.get('order');
    expect(id).toBeTruthy();

    await page.goto(productUrl);
    await expect(page.getByRole('spinbutton', { name: /^Stock:/ }).first()).toHaveValue('2');

    await page.goto(`/en/orders/${id}`);
    await page.getByRole('button', { name: 'More order actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Record payment', exact: true }).click();
    await page.getByLabel('Payment reference').fill(`e2e-payment-${id}`);
    await page.getByRole('button', { name: 'Record payment' }).click();
    await expect(page.getByText('Processing', { exact: true }).first()).toBeVisible();

    const progress = page.getByRole('region', { name: 'Order progress', exact: true });
    const refund = page.getByRole('region', { name: 'Merchandise refund', exact: true });
    const refundMode = refund.getByRole('combobox', { name: 'Refund mode', exact: true });
    const offline = refund.getByRole('button', { name: 'Record offline refund', exact: true });
    const expectRefundBalance = async (completed: string, remaining: string) => {
      await expect(progress.getByText(`Completed ${completed} USD · Reserved 0.00 USD · Remaining ${remaining} USD`, { exact: true })).toBeVisible();
    };
    const enterReceipt = async (reference: string) => {
      await refund.getByLabel('Refund reference', { exact: true }).fill(reference);
      await refund.getByLabel('Reference namespace', { exact: true }).fill('e2e-manual');
    };
    await expectRefundBalance('0.00', '18.00');
    await expect(offline).toBeVisible();
    await expect(refund.getByRole('button', { name: /^Request (provider )?refund$/i })).toHaveCount(0);
    await expect(refund.getByRole('option', { name: /provider/i })).toHaveCount(0);

    await refundMode.selectOption({ label: 'Partial refund' });
    await refund.getByRole('textbox', { name: 'Refund Flow Product #1 · Merchandise · Remaining refundable 18.00 USD', exact: true }).fill('6.00');
    await enterReceipt('e2e-offline-refund-partial');
    await offline.click();
    await expect(refund.getByRole('status')).toHaveText('Offline refund recorded.');
    await expectRefundBalance('6.00', '12.00');
    await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();

    await refundMode.selectOption({ label: 'Full remaining refund' });
    await expect(refund.getByText('Core confirmed remaining amount: 12.00 USD', { exact: true })).toBeVisible();
    await enterReceipt('e2e-offline-refund-remaining');
    await offline.click();
    await expectRefundBalance('18.00', '0.00');
    await expect(page.getByText('Refunded', { exact: true }).first()).toBeVisible();

    await page.goto(productUrl);
    await expect(page.getByRole('spinbutton', { name: /^Stock:/ }).first()).toHaveValue('2');
    await shop.goto(`/en/account/orders/${id}`);
    await expect(shop.getByText('Refunded', { exact: true })).toHaveCount(2);
    const refundHistory = shop.getByRole('region', { name: 'Refunds', exact: true });
    await expect(refundHistory.getByRole('listitem')).toHaveCount(2);
    for (const amount of ['6.00 USD', '12.00 USD']) {
      const entry = refundHistory.getByRole('listitem').filter({ has: refundHistory.getByText(amount, { exact: true }) });
      await expect(entry.getByText(/^Refund completed/)).toBeVisible();
    }
    await page.goto('/en/notifications');
    await expect(page.getByRole('row', { name: /refunded.*refund-buyer@e2e\.example/i })).toHaveCount(2);
  } finally {
    await shopContext.close();
  }
});
