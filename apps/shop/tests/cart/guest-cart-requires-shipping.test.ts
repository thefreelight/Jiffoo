import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A guest picks a top-up and goes to checkout. The storefront's checkout page asks for a delivery
// address whenever a cart line does not say `requiresShipping: false`, and the guest cart used to
// write `requiresShipping: true` on every line. So a guest buying something that is never shipped was
// asked for a full postal address, while the same product bought signed in was not.
//
// The rule these tests hold: a line is "not shipped" only when the product said so, explicitly.
// Anything else — the field missing, the product unreadable, a line saved before this existed —
// stays "shipped", because a physical product must never lose its address over a missing answer.

const getProductMock = vi.fn();
const addMock = vi.fn();
const getCartMock = vi.fn();

vi.mock('@/lib/api', () => ({
  cartApi: {
    addToCart: (...args: unknown[]) => addMock(...args),
    getCart: (...args: unknown[]) => getCartMock(...args),
  },
  productsApi: {
    getProduct: (...args: unknown[]) => getProductMock(...args),
  },
  apiClient: { getToken: () => window.localStorage.getItem('auth_token') },
}));

vi.mock('@/lib/pwa/offline-manager', () => ({
  getOfflineManager: () => ({ isOnline: () => true, queueForSync: vi.fn() }),
}));

const product = (overrides: Record<string, unknown> = {}) => ({
  id: 'plan-plus',
  name: 'ChatGPT Plus top-up',
  price: 148,
  images: [{ url: 'https://cdn.invalid/plus.jpg' }],
  variants: [{ id: 'plan-plus-variant', isActive: true }],
  ...overrides,
});
// Each product is added the way every storefront page does it: no product info, so the store reads
// the product itself. A null stands for "the read fails".
async function guestAddsToCart(...products: Array<Record<string, unknown> | null>) {
  vi.resetModules();
  window.localStorage.removeItem('auth_token');
  getProductMock.mockReset();
  for (const data of products) {
    if (data === null) getProductMock.mockResolvedValueOnce({ success: false, error: { message: 'Product not found' } });
    else getProductMock.mockResolvedValueOnce({ success: true, data });
  }
  const mod = await import('@/store/cart');
  for (const data of products) {
    const id = (data?.id as string | undefined) || 'plan-plus';
    await mod.useCartStore.getState().addToCart(id, 1, `${id}-variant`);
  }
  const { localCart, cart } = mod.useCartStore.getState();
  return { localCart, cart };
}

describe('guest cart lines and the shipping flag', () => {
  beforeEach(() => {
    getProductMock.mockReset();
    addMock.mockReset();
    getCartMock.mockReset();
    window.localStorage.clear();
  });

  it('shows the selected option in a guest cart instead of the base price', async () => {
    const { cart, localCart } = await guestAddsToCart(product({ price: 188, variants: [
      { id: 'base', name: 'Basic', salePrice: 188 },
      { id: 'plan-plus-variant', name: 'Max', salePrice: 1680 },
    ] }));
    expect(localCart[0]).toMatchObject({ price: 1680, variantName: 'Max' });
    expect(cart.items[0]).toMatchObject({ price: 1680, subtotal: 1680, variantName: 'Max' });
    expect(cart.total).toBe(1680);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('a product the catalogue says is not shipped gives a line that asks for no address', async () => {
    const { localCart, cart } = await guestAddsToCart(product({ requiresShipping: false }));
    expect(localCart[0].requiresShipping).toBe(false);
    expect(cart.items[0].requiresShipping).toBe(false);
  });

  it('a product the catalogue says is shipped keeps asking for an address', async () => {
    const { localCart, cart } = await guestAddsToCart(product({ requiresShipping: true }));
    expect('requiresShipping' in localCart[0]).toBe(false);
    expect(cart.items[0].requiresShipping).toBe(true);
  });

  it('a product that says nothing about shipping keeps asking for an address', async () => {
    const { cart } = await guestAddsToCart(product());
    expect(cart.items[0].requiresShipping).toBe(true);
  });

  it('a product that could not be read keeps asking for an address', async () => {
    const { localCart, cart } = await guestAddsToCart(null);
    expect(localCart[0].productName).toBeUndefined();
    expect(cart.items[0].requiresShipping).toBe(true);
  });

  it('a product whose read threw keeps asking for an address', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.resetModules();
    window.localStorage.removeItem('auth_token');
    getProductMock.mockReset();
    getProductMock.mockRejectedValueOnce(new Error('fetch failed'));
    const mod = await import('@/store/cart');
    await mod.useCartStore.getState().addToCart('plan-plus', 1, 'plan-plus-variant');
    expect(mod.useCartStore.getState().cart.items[0].requiresShipping).toBe(true);
    expect(warn).toHaveBeenCalled();
  });

  it('a line saved before the flag existed keeps asking for an address', async () => {
    vi.resetModules();
    const mod = await import('@/store/cart');
    const item = { productId: 'plan-plus', quantity: 1, variantId: 'plan-plus-variant', productName: 'ChatGPT Plus top-up', price: 148 };
    mod.useCartStore.setState({ localCart: [item] });
    await mod.useCartStore.getState().mergeGuestCart();
    expect(mod.useCartStore.getState().cart.items[0].requiresShipping).toBe(true);
  });

  it('only the line whose product said so drops the address; a shipped line still asks', async () => {
    const { cart } = await guestAddsToCart(
      product({ id: 'plan-plus', requiresShipping: false }),
      product({ id: 'card', name: 'Physical card', requiresShipping: true }),
    );
    expect(cart.items.map((line) => [line.productId, line.requiresShipping])).toEqual([['plan-plus', false], ['card', true]]);
  });

  it('adding the same product again keeps what the first add learned about shipping', async () => {
    const { localCart, cart } = await guestAddsToCart(product({ requiresShipping: false }), product({ requiresShipping: false }));
    expect(localCart).toHaveLength(1);
    expect(localCart[0].quantity).toBe(2);
    expect(cart.items[0].requiresShipping).toBe(false);
  });

  it('the product read for the line keeps its name, image and price as before', async () => {
    const { localCart } = await guestAddsToCart(product({ images: ['https://cdn.invalid/plain.jpg'], requiresShipping: false }));
    expect(localCart[0]).toMatchObject({ productName: 'ChatGPT Plus top-up', productImage: 'https://cdn.invalid/plain.jpg', price: 148, requiresShipping: false });
  });

  it('a product image that is an object is still read from its url', async () => {
    const { localCart } = await guestAddsToCart(product());
    expect(localCart[0].productImage).toBe('https://cdn.invalid/plus.jpg');
  });
});
