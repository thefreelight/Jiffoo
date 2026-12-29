// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { AddressBookPanel } from '../components/address-book-panel';
import { CheckoutDeliveryChoice, PromotionInput } from '../components/checkout-options';
import { GuestOrderRecovery } from '../components/guest-order-recovery';
import { QuotedPurchaseReview } from '../components/quoted-purchase-review';
import { OrderRefunds } from '../components/order-refunds';
import { addressFormValues } from '../lib/checkout-types';
import { defaultDelivery } from '../lib/address-book';

const roots: ReturnType<typeof createRoot>[] = [];
async function render(view: ReactNode) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(view)); return container;
}
afterEach(async () => {
  for (const root of roots.splice(0)) await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
function button(container: HTMLElement, label: string) {
  return [...container.querySelectorAll('button')].find(node => node.textContent === label)!;
}

const entry = { id: 'fixture-address', label: 'Example', version: '3', address: addressFormValues({ country: 'US', city: 'Example City' }) };
const book = { revision: '17', items: [entry], defaultAddressId: null };
const addressCopy = { title: 'Addresses', empty: 'Empty', add: 'Add', edit: 'Edit', remove: 'Remove', confirmRemove: 'Confirm remove', makeDefault: 'Make default', default: 'Default', label: 'Label', save: 'Save', cancel: 'Cancel', changed: 'Address book changed', failed: 'Failed', firstName: 'First name', lastName: 'Last name', phone: 'Phone', addressLine1: 'Line 1', addressLine2: 'Line 2', city: 'City', country: 'Country', state: 'State', postalCode: 'ZIP' };

it('does not infer a default and reloads a conflicting address-book mutation without replaying it', async () => {
  const mutate = vi.fn(async () => ({ kind: 'conflict' as const }));
  const read = vi.fn(async () => ({ ...book, revision: '18', defaultAddressId: entry.id }));
  expect(defaultDelivery(book)).toBeNull();
  const container = await render(<AddressBookPanel initial={book} port={{ mutate, read }} copy={addressCopy} countries={[]} />);
  await act(async () => button(container, 'Make default').click());
  expect(mutate).toHaveBeenCalledExactlyOnceWith({ kind: 'make-default', entryId: entry.id }, '17');
  expect(read).toHaveBeenCalledOnce();
  expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/changed/);
  expect(button(container, 'Make default')).toBeUndefined();
});

it('asks the buyer to reselect a changed saved address instead of accepting the latest revision automatically', async () => {
  const onSaved = vi.fn();
  const container = await render(<CheckoutDeliveryChoice book={book} value={{ kind: 'saved', id: entry.id, version: '2' }} onSaved={onSaved} onOneTime={vi.fn()} oneTime={null}
    copy={{ title: 'Delivery', oneTime: 'One-time', default: 'Default', changed: 'Review the changed address' }} />);
  expect(container.querySelector('input:checked')).toBeNull();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Review');
  await act(async () => container.querySelector('input')!.click());
  expect(onSaved).toHaveBeenCalledWith({ kind: 'saved', id: entry.id, version: '3' });
});

it('requires a separate explicit guest claim action', async () => {
  const claim = vi.fn(async () => {});
  const container = await render(<GuestOrderRecovery canClaim port={{ claim, request: vi.fn() }}
    copy={{ title: 'Guest order', email: 'Email', number: 'Order number', request: 'Request email', accepted: 'Request received', failed: 'Try later', claim: 'Claim', claimTitle: 'Review claim', confirmClaim: 'Confirm claim' }} />);
  await act(async () => button(container, 'Claim').click());
  expect(claim).not.toHaveBeenCalled();
  await act(async () => button(container, 'Confirm claim').click());
  expect(claim).toHaveBeenCalledOnce();
});

it('does not auto-confirm a replacement quotation', async () => {
  const confirm = vi.fn(async () => ({ kind: 'requote', reason: 'QUOTE_CHANGED' } as const)), refresh = vi.fn();
  const container = await render(<QuotedPurchaseReview quote={{ quoteId: 'fixture', confirmationDigest: 'fixture', expiresAt: new Date(Date.now() + 10_000).toISOString() }}
    summary={<p>Fixture amount</p>} confirm={confirm} onOrder={vi.fn()} onRefresh={refresh}
    copy={{ title: 'Review', expires: 'Expires', expired: 'Expired', confirm: 'Confirm', changed: 'Changed', retry: 'Retry', unknown: 'Unknown', existing: 'Check order', refresh: 'Refresh quote' }} />);
  await act(async () => button(container, 'Confirm').click());
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('Changed');
  await act(async () => button(container, 'Refresh quote').click());
  expect(refresh).toHaveBeenCalledOnce();
  expect(confirm).toHaveBeenCalledOnce();
});

it('renders only verified discounts and distinct pending and completed refunds', async () => {
  const container = await render(<><PromotionInput discounts={[{ id: 'discount', label: 'Fixture promotion', formattedAmount: '−$2.00' }]} onApply={vi.fn()} onClear={vi.fn()}
    copy={{ label: 'Code', apply: 'Apply', clear: 'Clear', discounts: 'Verified discounts' }} />
    <OrderRefunds items={[{ id: 'r1', amount: '3.00', currency: 'USD', status: 'completed' }, { id: 'r2', amount: '2.00', currency: 'USD', status: 'pending' }]}
      copy={{ title: 'Refunds', completed: 'Completed', pending: 'Pending', failed: 'Failed' }} /></>);
  expect(container.textContent).toContain('Fixture promotion−$2.00');
  expect(container.textContent).toContain('Completed3.00 USD');
  expect(container.textContent).toContain('Pending2.00 USD');
});
