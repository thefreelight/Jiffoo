import { beforeEach, expect, it, vi } from 'vitest';
import { CheckoutService } from '@/core/checkout/service';

const mocks = vi.hoisted(() => ({ callContract: vi.fn(), resolveSingleProvider: vi.fn() }));
vi.mock('@/core/cart/service', () => ({ CartService: {} }));
vi.mock('@/core/settings/service', () => ({ systemSettingsService: {} }));
vi.mock('@/core/extensions/registry', () => ({
  declaresContract: () => true,
  getAllPluginPackages: async () => [{ slug: 'chosen' }, { slug: 'other' }],
  getDefaultInstance: async () => ({ enabled: true }),
  listProviders: async () => [],
  resolveSingleProvider: mocks.resolveSingleProvider,
}));
vi.mock('@/core/extensions/runtime/plugin-runtime', () => ({ callContract: mocks.callContract }));
vi.mock('@/core/extensions/runtime/failure', () => ({ recordPluginFailure: async () => undefined }));
vi.mock('@/infra/shared-protection', () => ({ SharedProtectionUnavailable: class extends Error {} }));

const items = [{ productId: 'product', variantId: 'variant', quantity: 2, unitPriceMinor: 500 }];

beforeEach(() => {
  vi.resetAllMocks();
  mocks.resolveSingleProvider.mockResolvedValue({ pluginSlug: 'tax' });
  mocks.callContract.mockImplementation(async (slug, contract, _version, _method, payload) => {
    if (contract === 'payment') return { displayName: slug, supportedCurrencies: ['CAD'], requiresManualConfirmation: true, unpaidTimeoutMinutes: 30 };
    const taxMinor = payload.address.region === 'ON' ? 130 : 50;
    return { pricesIncludeTax: false, lines: [{ lineId: '0', taxMinor }], shippingTaxMinor: 0, totalTaxMinor: taxMinor };
  });
});

it('resolves only the chosen payment method for order placement without quoting tax', async () => {
  await expect(CheckoutService.orderProviders('CAD', items, { paymentMethod: 'chosen' }, false)).resolves.toMatchObject({
    shipping: null, payment: { displayName: 'chosen', unpaidTimeoutMinutes: 30 },
  });
  expect(mocks.callContract.mock.calls.map(([slug, contract, , method]) => [slug, contract, method])).toEqual([['chosen', 'payment', 'describe']]);
  expect(mocks.resolveSingleProvider).not.toHaveBeenCalled();
});

it.each([['ON', '1.30', '11.30'], ['BC', '0.50', '10.50']])('quotes digital goods for explicit tax jurisdiction %s', async (region, tax, total) => {
  const quote = await CheckoutService.quoteItems('CAD', items, { taxAddress: { country: 'ca', state: region } }, false, { requiresShippingQuote: false });
  expect(quote).toMatchObject({ shippingOptions: [], tax, total });
  expect(mocks.callContract.mock.calls.filter(([, contract]) => contract === 'tax')).toEqual([
    ['tax', 'tax', 1, 'calculate', expect.objectContaining({ address: expect.objectContaining({ country: 'CA', region }) })],
  ]);
});
