// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { CartSheet } from '../components/cart-sheet';
import { CartView } from '../components/cart-view';
import { useCartUI } from '../lib/cart-ui';
import type { Cart } from '../lib/checkout-types';

const fetchCart = vi.hoisted(() => vi.fn());
vi.mock('../lib/client-availability', () => ({
  availabilityFetch: fetchCart,
  useShopAvailability: () => ({ blocked: false, message: '', capture: () => false, clear: () => undefined }),
}));
const one: Cart = {
  items: [{ id: 'line', productId: 'product', variantId: 'variant', productName: 'QA item', productImage: '',
    price: 3, subtotal: 3, quantity: 1, maxQuantity: 5, requiresShipping: false }],
  itemCount: 1, subtotal: 3,
};
const two = { ...one, items: [{ ...one.items[0], quantity: 2, subtotal: 6 }], itemCount: 2, subtotal: 6 };

it('updates the full cart already behind the drawer when a drawer quantity is saved', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  useCartUI.setState({ open: true, count: null, lastAdded: null });
  let saved = one;
  fetchCart.mockImplementation(async (_path: string, init?: RequestInit) => {
    if (init?.method === 'PUT') saved = two;
    return new Response(JSON.stringify({ data: saved }));
  });
  try {
    await act(async () => root.render([
      createElement(CartView, { key: 'page', initial: one, locale: 'en', currency: 'USD', productLinks: {} }),
      createElement(CartSheet, { key: 'drawer', initial: one, locale: 'en', currency: 'USD', loggedIn: true }),
    ]));
    const stepper = mount.querySelector<HTMLInputElement>('main input[type="number"]');
    const plus = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(button =>
      button.getAttribute('aria-label')?.startsWith('Increase'));
    expect(stepper?.value).toBe('1');
    expect(plus).toBeDefined();
    await act(async () => plus!.click());
    expect(stepper?.value).toBe('2');
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    useCartUI.setState({ open: false, count: null, lastAdded: null });
    fetchCart.mockReset();
    vi.unstubAllGlobals();
  }
});

it('uses its own successful write response without rereading, but still refreshes when another surface changes the cart', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  useCartUI.setState({ open: true, count: null, lastAdded: null });
  fetchCart.mockImplementation(async (path: string, init?: RequestInit) =>
    new Response(JSON.stringify({ data: path === '/bff/cart/items/line' && init?.method === 'PUT' ? two : one })));
  try {
    await act(async () => root.render(createElement(CartSheet, { initial: one, locale: 'en', currency: 'USD', loggedIn: true })));
    expect(fetchCart.mock.calls.map(([path]) => path)).toEqual(['/bff/cart']);
    const plus = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(button =>
      button.getAttribute('aria-label')?.includes('Increase'));
    expect(plus).toBeDefined();
    await act(async () => plus!.click());
    expect(fetchCart.mock.calls.map(([path, init]) => [path, init?.method ?? 'GET'])).toEqual([
      ['/bff/cart', 'GET'], ['/bff/cart/items/line', 'PUT'],
    ]);
    expect(document.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('2');
    await act(async () => { window.dispatchEvent(new Event('cart-updated')); });
    expect(fetchCart).toHaveBeenCalledTimes(3);
    expect(document.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('1');
  } finally {
    await act(async () => root.unmount());
    mount.remove();
    useCartUI.setState({ open: false, count: null, lastAdded: null });
    fetchCart.mockReset();
    vi.unstubAllGlobals();
  }
});
