import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { OrderPaymentResume } from '../components/order-payment-resume';
import type { Order } from '../lib/checkout-types';
import { matchOrderPaymentChannels, type OrderPaymentChoices } from '../lib/order-payment-channels';
import advancedFixtures from '../../../packages/shared/contracts/advanced-order.fixtures.json';

const state = vi.hoisted(() => ({ values: [] as unknown[], cursor: 0, fetch: vi.fn(), assign: vi.fn(), reload: vi.fn(), blocked: false, capture: vi.fn() }));
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(),
  useRef: (initial: unknown) => {
    const index = state.cursor++;
    if (!(index in state.values)) state.values[index] = { current: initial };
    return state.values[index];
  },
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
const order = { id: 'order-1', currency: 'USD', status: 'PENDING', paymentStatus: 'PENDING' } as Order;
const channelCases = advancedFixtures.orderPaymentChannelCases;
function publishedChoices(recovery: typeof channelCases.activeSession.recovery | typeof channelCases.expiredSession.recovery) {
  const result = matchOrderPaymentChannels(order, { orderId: order.id, currency: order.currency, deadline: null, latestAttempt: null, channels: [], recovery });
  if (!result) throw new Error('Invalid published payment channel fixture');
  return result;
}
const available = publishedChoices(channelCases.activeSession.recovery);
const queryRequired = publishedChoices(channelCases.expiredSession.recovery);
function render(value = order, guest = false, choices: OrderPaymentChoices | null = available) {
  state.cursor = 0;
  return elements(OrderPaymentResume({ order: value, locale: 'en', guest, choices: choices ?? undefined }));
}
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
  expect(JSON.parse(request.body)).toEqual({ orderId: 'order-1', returnUrl: 'https://shop.example/en/checkout/return?order=order-1', cancelUrl: 'https://shop.example/en/checkout/cancel?order=order-1', existingOnly: true });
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
  const click = button().props.onClick as () => Promise<void>;
  await click();
  await click();
  expect(state.capture).toHaveBeenCalledWith(unavailable);
  expect(state.fetch).toHaveBeenCalledTimes(1);
  expect(button().props.disabled).toBe(true);
  expect(state.assign).not.toHaveBeenCalled();
});
it.each([
  ['ORDER_NOT_PAYABLE', 'This order no longer accepts payment.'],
  ['ORDER_ALREADY_PAID', 'This order is already paid.'],
  ['PAYMENT_METHOD_MISMATCH', 'This payment channel is unavailable for this order.'],
  ['PAYMENT_SESSION_STILL_CHARGEABLE', 'This payment session may still be charged. Wait until it is confirmed closed before trying again.'],
])('keeps the existing order and explains the Core refusal %s', async (code, message) => {
  const pending = { ...order, paymentAttemptState: 'PENDING' };
  const check = render(pending, true, queryRequired).find(node => node.type === 'button')!;
  expect(check.props.children).toBe('Check previous payment');
  state.fetch.mockResolvedValue(new Response(JSON.stringify({ error: { code, message: 'INTERNAL_PROVIDER_DETAIL' } }), { status: 409 }));
  await (check.props.onClick as () => Promise<void>)();
  const [path, request] = state.fetch.mock.calls[0];
  expect(path).toBe('/bff/payments/resume?owner=guest');
  expect(JSON.parse(request.body)).toEqual({
    orderId: order.id, returnUrl: 'https://shop.example/en/guest-order/order-1', cancelUrl: 'https://shop.example/en/guest-order/order-1', existingOnly: true,
  });
  const rendered = render(pending, true, queryRequired);
  expect(rendered.find(node => node.props.role === 'alert')?.props.children).toBe(message);
  expect(rendered.find(node => node.type === 'button')?.props.disabled).toBe(true);
  expect(state.assign).not.toHaveBeenCalled();
});
it('stays on the order when the returned payment destination is invalid', async () => {
  state.fetch.mockResolvedValue(Response.json({ data: { action: { type: 'redirect', url: 'ftp://provider.example/session' } } }));
  await (button().props.onClick as () => Promise<void>)();
  expect(button().props.disabled).toBe(true);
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
it.each(['PAYMENT_ATTEMPT_OPEN', 'PAYMENT_REQUIRES_REVIEW'] as const)('leaves only refresh when Core blocks both actions with %s', async reason => {
  const nodes = render(order, false, { channels: [], recovery: { status: 'BLOCKED', reason } });
  const buttons = nodes.filter(node => node.type === 'button');
  expect(buttons.map(node => node.props.children)).toEqual(['Refresh payment status']);
  (buttons[0].props.onClick as () => void)();
  expect(state.fetch).not.toHaveBeenCalled();
  expect(state.reload).toHaveBeenCalledTimes(1);
});
it('asks Core to reconcile an unknown advanced session without creating a replacement after refusal', async () => {
  const advancedOrder = { ...order, paymentAttemptState: 'UNKNOWN' };
  const check = render(advancedOrder, false, queryRequired).find(node => node.type === 'button')!;
  expect(check.props.children).toBe('Check previous payment');
  state.fetch.mockResolvedValue(new Response(JSON.stringify({ error: { code: 'PAYMENT_OUTCOME_UNKNOWN' } }), { status: 409 }));
  await (check.props.onClick as () => Promise<void>)();
  expect(state.fetch.mock.calls.map(call => call[0])).toEqual(['/bff/payments/resume']);
  expect(render(advancedOrder, false, queryRequired).find(node => node.type === 'button')!.props.disabled).toBe(true);
  expect(state.assign).not.toHaveBeenCalled();
});

it('starts only an explicitly selected eligible channel and does not repeat an ambiguous guest request', async () => {
  const choices: OrderPaymentChoices = { recovery: { status: 'BLOCKED', reason: 'ORDER_NOT_PAYABLE' }, channels: [
    { pluginSlug: 'previous', displayName: 'Previous channel', eligible: false, reason: 'PLUGIN_DISABLED' },
    { pluginSlug: 'alternate', displayName: 'Alternate channel', eligible: true, reason: null },
  ] };
  const draw = () => render(order, true, choices);
  const submit = () => draw().find(node => node.type === 'button' && node.props.children === 'Pay with selected channel')!;
  const choose = (slug: string) => draw().find(node => node.type === 'input' && node.props.value === slug)!;
  expect(choose('previous').props.disabled).toBe(true);
  expect(submit().props.disabled).toBe(true);
  (choose('previous').props.onChange as () => void)();
  await (submit().props.onClick as () => Promise<void>)();
  expect(state.fetch).not.toHaveBeenCalled();
  (choose('alternate').props.onChange as () => void)();
  state.fetch.mockRejectedValue(new Error('Lost response'));
  const click = submit().props.onClick as () => Promise<void>;
  await click(); await click();
  expect(state.fetch).toHaveBeenCalledTimes(1);
  const [path, request] = state.fetch.mock.calls[0];
  expect(path).toBe('/bff/payments/create-session?owner=guest');
  expect(JSON.parse(request.body)).toEqual({
    orderId: order.id, paymentMethod: 'alternate', idempotencyKey: expect.any(String),
    successUrl: 'https://shop.example/en/guest-order/order-1', cancelUrl: 'https://shop.example/en/guest-order/order-1',
  });
  expect(submit().props.disabled).toBe(true);
  expect(state.assign).not.toHaveBeenCalled();
});

it('rejects a channel snapshot for another order or currency and exposes only refresh', () => {
  const wire = { orderId: order.id, currency: order.currency, deadline: null, latestAttempt: null, ...available };
  expect(matchOrderPaymentChannels(order, wire)).toEqual(available);
  expect(matchOrderPaymentChannels(order, { ...wire, orderId: 'other' })).toBeUndefined();
  expect(matchOrderPaymentChannels(order, { ...wire, currency: 'EUR' })).toBeUndefined();
  expect(render(order, false, null).filter(node => node.type === 'button').map(node => node.props.children)).toEqual(['Refresh payment status']);
  expect(state.fetch).not.toHaveBeenCalled();
});
