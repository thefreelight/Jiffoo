// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { RefundProjection, type RefundPort } from '../components/orders/RefundProjection';

it('renders capture balances as supplied and recovers an ambiguous refund using the original request', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const element = document.createElement('div'); document.body.append(element);
  const root = createRoot(element);
  const submit = vi.fn<RefundPort['submit']>().mockRejectedValue(new Error('Lost response'));
  const recover = vi.fn<RefundPort['recover']>().mockResolvedValue({ kind: 'pending' });
  const button = (label: string) => [...element.querySelectorAll('button')].find(node => node.textContent === label)!;
  try {
    await act(async () => root.render(<RefundProjection captures={[{ id: 'c1', label: 'Fixture capture', currency: 'USD', completed: '5.00',
      pending: '3.00', remaining: '12.00', entries: [], enabledActions: ['provider'] }]} port={{ submit, recover }} onRefresh={vi.fn()}
      copy={{ title: 'Refunds', completed: 'Completed', pending: 'Pending', remaining: 'Remaining', offline: 'Record offline', provider: 'Request provider refund',
        reference: 'Reference', amount: 'Amount', reason: 'Reason', submit: 'Submit', unknown: 'Outcome unknown', check: 'Check original request', failed: 'Failed', accepted: 'Accepted' }} />));
    expect(element.textContent).toMatch(/Completed5.00 USD.*Pending3.00 USD.*Remaining12.00 USD/);
    expect(button('Record offline')).toBeUndefined();
    await act(async () => button('Request provider refund').click());
    element.querySelector<HTMLInputElement>('input[name="amount"]')!.value = '2.00';
    await act(async () => button('Submit').click());
    expect(element.querySelector('[role="alert"]')?.textContent).toBe('Outcome unknown');
    expect(button('Request provider refund').disabled).toBe(true);
    await act(async () => button('Check original request').click());
    expect(recover).toHaveBeenCalledExactlyOnceWith(submit.mock.calls[0][0]);
    expect(submit).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); element.remove(); vi.unstubAllGlobals(); }
});
