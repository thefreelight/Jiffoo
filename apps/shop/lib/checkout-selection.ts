const CHECKOUT_SELECTED_ITEMS_KEY = 'checkout_selected_item_ids';

export function persistSelectedCartItemIds(itemIds: string[]): void {
  if (typeof window === 'undefined') return;
  sessionStorage.setItem(CHECKOUT_SELECTED_ITEMS_KEY, JSON.stringify(itemIds));
}

export function readSelectedCartItemIds(): string[] | null {
  if (typeof window === 'undefined') return null;
  const raw = sessionStorage.getItem(CHECKOUT_SELECTED_ITEMS_KEY);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
  } catch {
    return null;
  }
}

export function clearSelectedCartItemIds(): void {
  if (typeof window === 'undefined') return;
  sessionStorage.removeItem(CHECKOUT_SELECTED_ITEMS_KEY);
}

// What the checkout takes after leaving the cart. A shopper who has to sign in first gets the whole
// cart: the guest cart is moved to the account on sign-in and its item ids change with it, so a
// selection of guest items would match nothing there.
export function handSelectionToCheckout(itemIds: string[], signedIn: boolean): void {
  if (signedIn) {
    persistSelectedCartItemIds(itemIds);
    return;
  }

  clearSelectedCartItemIds();
}

type CheckoutLine = { productId: string; variantId: string; quantity: number };
export type ReviewedLine = CheckoutLine & { expectedUnitPrice: number };

// A theme may confirm current prices for a persisted guest basket. The cart still
// determines the order lines. The server verifies each expected price independently.
export function reviewedCheckoutItems(items: CheckoutLine[], reviewed?: ReviewedLine[]) {
  if (reviewed !== undefined && (!Array.isArray(reviewed) || reviewed.length !== items.length)) {
    return null;
  }
  const result: (CheckoutLine & { expectedUnitPrice?: number })[] = [];
  for (const [index, { productId, quantity, variantId }] of items.entries()) {
    if (reviewed === undefined) {
      result.push({ productId, quantity, variantId });
      continue;
    }
    const row = reviewed[index];
    if (!row || row.productId !== productId || row.variantId !== variantId ||
        row.quantity !== quantity || !Number.isFinite(row.expectedUnitPrice) || row.expectedUnitPrice < 0) {
      return null;
    }
    result.push({ productId, quantity, variantId, expectedUnitPrice: row.expectedUnitPrice });
  }
  return result;
}
