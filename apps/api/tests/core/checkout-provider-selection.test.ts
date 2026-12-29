import { beforeEach, expect, it, vi } from 'vitest';
import { CheckoutService } from '@/core/checkout/service';

const mocks = vi.hoisted(() => ({ callContract: vi.fn(), resolveSingleProvider: vi.fn() }));
vi.mock('@/core/cart/service', () => ({ CartService: {} }));
vi.mock('@/core/settings/service', () => ({ systemSettingsService: { getSetting: async () => null } }));
vi.mock('@/core/extensions/registry', () => ({
  createCheckoutProviderDiscovery: () => ({
    payment: async (selected?: string) => ['chosen', 'other'].filter(slug => !selected || slug === selected),
    shipping: async () => [],
  }),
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

it('prices the chosen payment method and the authoritative tax once', async () => {
  await expect(CheckoutService.priceOrder('CAD', items, { paymentMethod: 'chosen', taxAddress: { country: 'ca', state: 'ON' } }, false)).resolves.toMatchObject({
    shipping: null, unpaidTimeoutMinutes: 30, tax: { totalTaxMinor: 130, pricesIncludeTax: false },
  });
  expect(mocks.callContract.mock.calls.map(([slug, contract, , method]) => [slug, contract, method])).toEqual([
    ['chosen', 'payment', 'describe'],
    ['other', 'payment', 'describe'],
    ['tax', 'tax', 'calculate'],
  ]);
  expect(mocks.resolveSingleProvider).toHaveBeenCalledExactlyOnceWith('tax');
});

it.each([['ON', '1.30', '11.30'], ['BC', '0.50', '10.50']])('quotes digital goods for explicit tax jurisdiction %s', async (region, tax, total) => {
  const quote = await CheckoutService.quoteItems('CAD', items, { taxAddress: { country: 'ca', state: region } }, false, { requiresShippingQuote: false });
  expect(quote).toMatchObject({ shippingOptions: [], tax, total });
  expect(mocks.callContract.mock.calls.filter(([, contract]) => contract === 'tax').map(call => call.slice(0, 5))).toEqual([
    ['tax', 'tax', 1, 'calculate', expect.objectContaining({ address: expect.objectContaining({ country: 'CA', region }) })],
  ]);
});
