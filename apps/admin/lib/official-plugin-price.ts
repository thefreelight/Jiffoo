import type { OfficialCatalogItem } from '@/lib/api';

/** The price line of a catalog card, said through the dictionary so that the
 * card reads as one language on every admin. */
export function formatPrice(
  item: Pick<OfficialCatalogItem, 'pricingModel' | 'price' | 'currency' | 'freeBase'>,
  getText: (key: string, fallback: string) => string,
): string {
  if (item.freeBase) {
    // A membership item whose basic features everyone may use.
    return getText('merchant.extensions.priceFreeBase', 'Free · Pro features with membership');
  }
  if (item.pricingModel === 'member') {
    return getText('merchant.extensions.priceIncluded', 'Included with membership');
  }
  if (item.pricingModel === 'free' || item.price <= 0) {
    return getText('merchant.extensions.priceFree', 'Free');
  }
  const amount = `${item.currency} ${item.price}`;
  const kind =
    item.pricingModel === 'subscription'
      ? getText('merchant.extensions.priceSubscription', 'Subscription')
      : getText('merchant.extensions.priceOneTime', 'One-time');
  return `${kind} · ${amount}`;
}
