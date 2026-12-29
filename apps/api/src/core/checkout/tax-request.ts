import type { TaxV1Input } from '@jiffoo/shared';

export type CommerceAddress = { country: string; state?: string; city?: string; postalCode?: string; addressLine1?: string; addressLine2?: string };
export type PricedLine = { productId: string; variantId: string; quantity: number; unitPriceMinor: number; discountMinor?: number };

export class TaxAddressError extends Error {
  constructor(readonly issue: 'invalid_string' | 'TAX_ADDRESS_REQUIRED') {
    super(issue);
  }
}

type AddressInput = Omit<CommerceAddress, 'country'> & { country?: string };

export function normalizeTaxAddress(address?: AddressInput, shipping?: AddressInput): CommerceAddress | undefined {
  const source = address ?? shipping;
  if (!source) return undefined;
  const country = source.country?.trim().toUpperCase();
  if (address && !/^[A-Z]{2}$/.test(country ?? '')) {
    throw new TaxAddressError('invalid_string');
  }
  if (!country) return undefined;
  return {
    country,
    state: source.state?.trim() || undefined,
    city: source.city?.trim() || undefined,
    postalCode: source.postalCode?.trim() || undefined,
    addressLine1: source.addressLine1?.trim() || undefined,
    addressLine2: source.addressLine2?.trim() || undefined,
  };
}

export function buildTaxRequest(currency: string, items: PricedLine[], shippingAmountMinor: number, address?: CommerceAddress): TaxV1Input<'calculate'> {
  if (!address) throw new TaxAddressError('TAX_ADDRESS_REQUIRED');
  return {
    currency,
    lines: items.map(({ productId, variantId, quantity, unitPriceMinor, discountMinor = 0 }, index) => ({
      lineId: String(index), productId, variantId, quantity, amountMinor: unitPriceMinor * quantity - discountMinor,
    })),
    shippingAmountMinor,
    address: { country: address.country, region: address.state, city: address.city, postalCode: address.postalCode, line1: address.addressLine1, line2: address.addressLine2 },
  };
}
