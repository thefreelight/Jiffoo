import type { ApiResponse } from 'shared';
import type { StoreContext } from '@/lib/store-context';

/** An answer from the core, as far as the decisions below read it. */
export type PaymentAnswer = Pick<ApiResponse, 'error' | 'message'> | null | undefined;

/**
 * True when the store has no way to take this payment yet. The core names every such reason
 * alike — `EPAY_NOT_CONFIGURED`, `PAYMENT_METHOD_NOT_CONFIGURED` — and each of them means the
 * same thing to the shopper: nothing they can fix by trying again.
 */
export function isPaymentNotSetUp(response: PaymentAnswer): boolean {
  return /NOT_CONFIGURED$/.test(response?.error?.code ?? '');
}

/**
 * What the shopper is told when a payment could not be started. A store that takes no payment
 * yet says so in so many words; any other reason is given as the store's own words for it, and
 * when there are none, the general ones.
 */
export function paymentFailureText(response: PaymentAnswer, texts: { notSetUp: string; general: string }): string {
  if (isPaymentNotSetUp(response)) return texts.notSetUp;
  return response?.error?.message || response?.message || texts.general;
}

/** Whether a visitor without an account may order and pay in this store. */
export function guestCheckoutAllowed(storeContext: Pick<StoreContext, 'checkout'> | null | undefined): boolean {
  return storeContext?.checkout?.guestCheckout === true;
}

/**
 * Whether the checkout must stop and say the store takes no payment yet: only once the store
 * answered which ways it takes payment and the answer is none. A list that failed to load is
 * not an answer — there the checkout goes on as it always did.
 */
export function takesNoPayment(answered: boolean, methods: ReadonlyArray<unknown>): boolean {
  return answered && methods.length === 0;
}
