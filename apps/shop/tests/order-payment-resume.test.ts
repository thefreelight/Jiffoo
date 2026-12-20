import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { OrderPaymentResume } from '../components/order-payment-resume';
import type { Order } from '../lib/checkout-types';

const state = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, fetch: vi.fn(), assign: vi.fn(), reload: vi.fn(), blocked: false, capture: vi.fn() }));
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(),
  useRef: () => ({ current: false }),
  useState: (initial: unknown) => { const index = state.cursor++; if (!(index in state.values)) state.values[index] = initial; return [state.values[index], (value: unknown) => { state.values[index] = value; }]; },
}));
vi.mock('../lib/client-availability', () => ({ availabilityFetch: state.fetch, useShopAvailability: () => ({ blocked: state.blocked, message: '', clear: vi.fn(), capture: state.capture }) }));
type Element = ReactElement<Record<string, unknown>>;
function elements(node: ReactNode): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement(node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children as ReactNode)];
}
const order = { id: 'order-1', status: 'PENDING', paymentStatus: 'PENDING' } as Order;
function render(value = order) { state.cursor = 0; return elements(OrderPaymentResume({ order: value, locale: 'en' })); }
function button() { return render().find(node => node.type === 'button')!; }
beforeEach(() => {
  state.values = []; state.cursor = 0; state.blocked = false; vi.clearAllMocks(); state.capture.mockReturnValue(false);
  vi.stubGlobal('window', { location: { origin: 'https://shop.example', assign: state.assign, reload: state.reload } });
});
it.each([
  [{ type: 'redirect', url: 'https://provider.example/original' }, 'https://provider.example/original'],
  [{ type: 'instructions', text: 'Transfer funds' }, '/en/checkout/complete?order=order-1'],
])('continues the existing action %j', async (action, destination) => {
  state.fetch.mockResolvedValue(new Response(JSON.stringify({ data: { action } })));
  await (button().props.onClick as () => Promise<void>)();
  expect(state.assign).toHaveBeenCalledWith(destination);
  const [path, request] = state.fetch.mock.calls[0];
  expect(path).toBe('/bff/payments/resume');
  expect(JSON.parse(request.body)).toEqual({ orderId: 'order-1', returnUrl: 'https://shop.example/en/checkout/return?order=order-1', cancelUrl: 'https://shop.example/en/checkout/cancel?order=order-1' });
});
it('prevents concurrent submissions', async () => {
  let finish!: (value: Response) => void;
  state.fetch.mockReturnValue(new Promise<Response>(resolve => { finish = resolve; }));
  const click = button().props.onClick as () => Promise<void>;
  const first = click(); await click();
  expect(state.fetch).toHaveBeenCalledTimes(1);
  finish(new Response('{}', { status: 409 })); await first;
  expect(button().props.disabled).toBe(true);
  expect(state.assign).not.toHaveBeenCalled();
});
it('honors availability blocking', async () => {
  state.blocked = true;
  expect(button().props.disabled).toBe(true);
  await (button().props.onClick as () => Promise<void>)();
  expect(state.fetch).not.toHaveBeenCalled();
});
it('captures unavailable responses without navigating or retrying', async () => {
  const unavailable = new Error('Unavailable');
  state.capture.mockReturnValue(true); state.fetch.mockRejectedValue(unavailable);
  await (button().props.onClick as () => Promise<void>)();
  expect(state.capture).toHaveBeenCalledWith(unavailable);
  expect(state.fetch).toHaveBeenCalledTimes(1);
  expect(state.assign).not.toHaveBeenCalled();
});
it.each(['PAYMENT_OUTCOME_UNKNOWN', 'PAYMENT_REQUIRES_REVIEW', 'PAYMENT_ATTEMPT_OPEN', 'PAYMENT_SESSION_STILL_CHARGEABLE'])('requires checking status after %s', async code => {
  state.fetch.mockResolvedValue(new Response(JSON.stringify({ error: { code } }), { status: 409 }));
  await (button().props.onClick as () => Promise<void>)();
  expect(button().props.disabled).toBe(true);
  expect(render().some(node => node.props.role === 'alert')).toBe(true);
  expect(state.fetch).toHaveBeenCalledTimes(1);
  expect(state.assign).not.toHaveBeenCalled();
  const refresh = render().find(node => node.type === 'button' && node.props.children === 'Refresh payment status')!;
  (refresh.props.onClick as () => void)();
  expect(state.reload).toHaveBeenCalledTimes(1);
  expect(state.fetch).toHaveBeenCalledTimes(1);
});
it.each(['PAID', 'CANCELLED'])('hides payment for %s orders', status => {
  expect(render({ ...order, status } as Order)).toEqual([]);
});
it('hides payment for paid payment status', () => {
  expect(render({ ...order, paymentStatus: 'PAID' } as Order)).toEqual([]);
});
it.each(['UNKNOWN', 'CREATING', 'REQUIRES_REVIEW'] as const)('blocks known %s attempts until the order is refreshed', async paymentAttemptState => {
  const nodes = render({ ...order, paymentAttemptState });
  const buttons = nodes.filter(node => node.type === 'button');
  expect(buttons[0].props.disabled).toBe(true);
  await (buttons[0].props.onClick as () => Promise<void>)();
  expect(state.fetch).not.toHaveBeenCalled();
  (buttons[1].props.onClick as () => void)();
  expect(state.reload).toHaveBeenCalledTimes(1);
  expect(render(order).find(node => node.type === 'button')!.props.disabled).toBe(false);
});
