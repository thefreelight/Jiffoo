// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VariantPicker } from '@/components/variant-picker';
import { storefrontMessages } from '@/lib/storefront-messages';

const { push, fetchCart } = vi.hoisted(() => ({ push: vi.fn(), fetchCart: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('@/lib/client-availability', () => ({
  availabilityFetch: fetchCart,
  useShopAvailability: () => ({ blocked: false, clear: vi.fn(), capture: () => false }),
}));

const variants = [{ id: 'synthetic-variant', name: 'Synthetic option', salePrice: 17.25,
  skuCode: null, stock: 4, attributes: null }];
const label = 'Buy now';
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function button(text: string) {
  return Array.from(container.querySelectorAll('button')).find((node) => node.textContent === text);
}

async function show(loggedIn: boolean, buyNowLabel?: string, stock = 4) {
  await act(async () => root.render(<VariantPicker locale="en" currency="USD" labels={storefrontMessages('en').product}
    slug="synthetic-product" productId="synthetic-product" loggedIn={loggedIn} variants={[{ ...variants[0], stock }]}
    requestedVariant="synthetic-variant" buyNowLabel={buyNowLabel} />));
}

describe('branded direct checkout', () => {
  it('submits the selected Core cart item once and only then opens checkout', async () => {
    let resolve!: (response: Response) => void;
    fetchCart.mockReturnValueOnce(new Promise<Response>((done) => { resolve = done; }));
    await show(true, label);
    await act(async () => {
      button(label)!.click();
      button(storefrontMessages('en').product.addToCart)!.click();
    });
    expect(fetchCart).toHaveBeenCalledTimes(1);
    expect(fetchCart).toHaveBeenCalledWith('/bff/cart/items', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ productId: 'synthetic-product', variantId: 'synthetic-variant', quantity: 1 }),
    }));
    expect(push).not.toHaveBeenCalled();
    await act(async () => resolve(Response.json({ data: {} })));
    expect(push).toHaveBeenCalledExactlyOnceWith('/en/checkout');
  });

  it('keeps the shopper on the product after a stock rejection', async () => {
    fetchCart.mockResolvedValueOnce(Response.json({ error: { code: 'INSUFFICIENT_STOCK', details: { availableQuantity: 0 } } }, { status: 409 }));
    await show(true, label);
    await act(async () => button(label)!.click());
    expect(push).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('0');
    expect(button(label)?.disabled).toBe(false);
  });

  it('preserves the requested variant through sign-in without writing a cart', async () => {
    await show(false, label);
    await act(async () => button(label)!.click());
    const target = new URL(push.mock.calls[0][0], 'http://shop.local');
    expect(target.pathname).toBe('/en/login');
    expect(target.searchParams.get('next')).toBe('/en/products/synthetic-product?variant=synthetic-variant');
    expect(fetchCart).not.toHaveBeenCalled();
  });

  it('does not offer the extra action on Default and disables it when sold out', async () => {
    await show(true);
    expect(button(label)).toBeUndefined();
    await show(true, label, 0);
    expect(button(label)?.disabled).toBe(true);
    expect(fetchCart).not.toHaveBeenCalled();
  });
});
