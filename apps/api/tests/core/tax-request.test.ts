import { describe, expect, it } from 'vitest';
import { taxV1Methods } from '@jiffoo/shared';
import { buildTaxRequest, normalizeTaxAddress } from '@/core/checkout/tax-request';

const line = { productId: 'p1', variantId: 'v1', quantity: 3, unitPriceMinor: 199 };

describe('tax contract request', () => {
  it('uses the explicit jurisdiction and holds authoritative amounts in minor units', () => {
    const address = normalizeTaxAddress({ country: ' ca ', state: ' ON ' }, { country: 'US', state: 'WA' });
    const request = buildTaxRequest('CAD', [line], 25, address);
    expect(taxV1Methods.calculate.input.parse(request)).toMatchObject({
      currency: 'CAD', address: { country: 'CA', region: 'ON' },
      shippingAmountMinor: 25, lines: [{ lineId: '0', amountMinor: 597 }],
    });
  });

  it('builds the same jurisdiction for a standalone tax address or a shipping fallback', () => {
    const address = { country: 'ca', state: 'ON', postalCode: ' A1A 1A1 ', addressLine1: ' ' };
    expect(buildTaxRequest('CAD', [line], 0, normalizeTaxAddress(address))).toEqual(
      buildTaxRequest('CAD', [line], 0, normalizeTaxAddress(undefined, address)),
    );
  });

  it('does not silently use shipping when an explicit jurisdiction is invalid', () => {
    expect(() => normalizeTaxAddress({ country: '?' }, { country: 'US' })).toThrow(expect.objectContaining({ issue: 'invalid_string' }));
    expect(() => buildTaxRequest('CAD', [line], 0)).toThrow(expect.objectContaining({ issue: 'TAX_ADDRESS_REQUIRED' }));
  });
});
