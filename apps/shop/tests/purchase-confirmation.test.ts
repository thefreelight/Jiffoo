import { expect, it, vi } from 'vitest';
import { purchaseConfirmation } from '../lib/purchase-confirmation';
import { transactionTransport } from '../lib/transaction-transport';

const quote = { quoteId: 'fixture-quote', confirmationDigest: 'fixture-digest', expiresAt: '2027-01-01T00:00:00Z' };
const expiresAt = Date.parse(quote.expiresAt);
const saved = () => Response.json({ success: true, data: { replayed: true, order: { id: 'original-order' } } });

it('deduplicates clicks, then replays the same body and key after an ambiguous response and expiration', async () => {
  let fail!: (reason: Error) => void;
  let time = expiresAt - 1;
  const send = vi.fn().mockReturnValueOnce(new Promise<Response>((_, reject) => { fail = reject; })).mockImplementationOnce(saved);
  const selectKey = vi.fn(() => 'original-key');
  const confirm = purchaseConfirmation(quote, send, selectKey, () => time);
  const first = confirm();
  expect(confirm()).toBe(first);
  fail(new Error('Connection dropped after submission'));
  expect(await first).toEqual({ kind: 'unknown' });
  time = expiresAt + 1;
  expect(await confirm()).toEqual({ kind: 'ordered', orderId: 'original-order', recovered: true });
  expect(await confirm()).toEqual({ kind: 'ordered', orderId: 'original-order', recovered: true });
  expect(send.mock.calls).toEqual(Array.from({ length: 2 }, () => [{ quoteId: quote.quoteId, confirmationDigest: quote.confirmationDigest }, 'original-key']));
  expect(selectKey).toHaveBeenCalledOnce();
});

it('requires a new quote when an unsent quotation has expired', async () => {
  const send = vi.fn();
  const confirm = purchaseConfirmation(quote, send, () => 'never-used', () => expiresAt);
  expect(await confirm()).toEqual({ kind: 'requote', reason: 'QUOTE_EXPIRED' });
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ['QUOTE_CHANGED', { kind: 'requote', reason: 'QUOTE_CHANGED' }],
  ['QUOTE_CONSUMED', { kind: 'check-existing' }],
])('does not turn %s into an automatic second purchase', async (code, outcome) => {
  const send = vi.fn(async () => Response.json({ success: false, error: { code } }, { status: 409 }));
  const confirm = purchaseConfirmation(quote, send, () => 'key', () => expiresAt - 1);
  expect(await confirm()).toEqual(outcome);
  expect(await confirm()).toEqual(outcome);
  expect(send).toHaveBeenCalledOnce();
});

it('posts only the confirmed quote and digest and keeps the idempotency key in the approved header', async () => {
  const send = vi.fn(async () => saved());
  const transport = transactionTransport(send);
  const confirm = purchaseConfirmation(quote, transport.confirm, () => 'same-logical-attempt', () => expiresAt - 1);
  expect(await confirm()).toEqual({ kind: 'ordered', orderId: 'original-order', recovered: true });
  expect(send.mock.calls).toEqual([['/checkout/confirm', {
    method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'same-logical-attempt' },
    body: JSON.stringify({ quoteId: quote.quoteId, confirmationDigest: quote.confirmationDigest }),
  }]]);
});
