import { describe, expect, it } from 'vitest';
import { formatPrice } from '../../lib/official-plugin-price';

const translate = (key: string, fallback: string) =>
  key === 'merchant.extensions.priceIncluded' ? '会员包含' : fallback;
const member = { pricingModel: 'member', currency: 'USD', price: 99 } as const;

describe('official plugin prices', () => {
  it.each([0, 99, 299])('never quotes the listing amount %i as an annual fee', (price) => {
    expect(formatPrice({ ...member, price }, translate)).toBe('会员包含');
  });

  it('preserves the free base distinction', () => {
    expect(formatPrice({ ...member, freeBase: true }, translate)).toBe('Free · Pro features with membership');
  });

  it.each([
    ['free', 'Free'],
    ['one_time', 'One-time · USD 99'],
    ['subscription', 'Subscription · USD 99'],
  ] as const)('preserves %s labels', (pricingModel, expected) => {
    expect(formatPrice({ ...member, pricingModel }, translate)).toBe(expected);
  });
});
