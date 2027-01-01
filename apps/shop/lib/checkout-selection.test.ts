import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { reviewedCheckoutItems, handSelectionToCheckout, persistSelectedCartItemIds, readSelectedCartItemIds } from './checkout-selection';

// The cart hands over to the checkout. A shopper who has to sign in first gets the whole cart: the guest
// cart is moved to the account on sign-in and its item ids change in the move, so a selection made of
// guest items matched nothing there and the checkout sent them back with "invalid selection".
describe('handSelectionToCheckout', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  afterEach(() => {
    window.sessionStorage.clear();
  });

  it('carries the selection over for a shopper who is signed in', () => {
    handSelectionToCheckout(['line-1', 'line-2'], true);

    expect(readSelectedCartItemIds()).toEqual(['line-1', 'line-2']);
  });

  it('carries nothing over for a shopper who has to sign in first', () => {
    handSelectionToCheckout(['local-0'], false);

    expect(readSelectedCartItemIds()).toBeNull();
  });

  it('drops a selection left from an earlier attempt when the shopper has to sign in', () => {
    persistSelectedCartItemIds(['local-0']);

    handSelectionToCheckout(['local-0'], false);

    expect(readSelectedCartItemIds()).toBeNull();
  });
});

describe('reviewedCheckoutItems', () => {
  const item = { productId: 'membership', variantId: 'max', quantity: 1 };
  const quote = { ...item, expectedUnitPrice: 1680 };
  it('preserves the original shape for themes without a quote', () => {
    expect(reviewedCheckoutItems([item])).toEqual([item]);
  });
  it('carries only a matching reviewed price into checkout', () => {
    expect(reviewedCheckoutItems([item], [quote])).toEqual([quote]);
    expect(reviewedCheckoutItems([item], [])).toBeNull();
    expect(reviewedCheckoutItems([item], [{ ...quote, variantId: 'basic' }])).toBeNull();
    expect(reviewedCheckoutItems([item], [{ ...quote, quantity: 2 }])).toBeNull();
    expect(reviewedCheckoutItems([item], [{ ...quote, expectedUnitPrice: NaN }])).toBeNull();
  });
});
