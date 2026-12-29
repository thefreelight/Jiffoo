import type { QuoteConfirmation } from './purchase-confirmation';

// Do not construct the wire DTO for unfinished projections from the view model.
// The caller supplies an authenticated, same-origin transport with an approved allowlist.
type Transport = (path: string, request: RequestInit) => Promise<Response>;
export function transactionTransport(send: Transport) {
  const post = (path: string, body: unknown, key?: string) => send(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { 'Idempotency-Key': key } : {}) },
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  return {
    confirm: (quote: Pick<QuoteConfirmation, 'quoteId' | 'confirmationDigest'>, key: string) =>
      post('/checkout/confirm', { quoteId: quote.quoteId, confirmationDigest: quote.confirmationDigest }, key),
    mergeCarts: (input: { guestRevision: string; customerRevision: string }) => post('/cart/merge', input),
    requestGuestRecovery: (input: { orderNumber: string; email: string; purpose: string }) => post('/checkout/guest/recovery-requests', input),
    claimGuestOrder: (orderId: string, token: string) => post('/orders/' + encodeURIComponent(orderId) + '/claim', { token }),
    exchangeGuestRecovery: (token: string) => post('/checkout/guest/recovery-exchanges', { token }),
  };
}
