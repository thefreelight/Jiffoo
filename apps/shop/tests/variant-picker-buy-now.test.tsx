// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VariantPicker } from '@/components/variant-picker';
import { CheckoutSummary } from '@/components/checkout-summary';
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

it('displays customer eSIM facts on the product and checkout without leaking variant metadata', async () => {
  const attributes = {
    esim: { destinations: ['HK', 'MO', 'HK'], data: { gb: 1 }, validityDays: 7, bossOdooId: 279 },
    provider: 'supplier-only',
    bokmooCatalogQa: { sourceProductId: 'private-provenance' },
  };
  const variant = { ...variants[0], attributes };
  const title = 'Coverage: HK, MO · Data: 1 GB · Validity: 7 days';
  await act(async () => root.render(<VariantPicker locale="en" currency="USD" labels={storefrontMessages('en').product}
    slug="synthetic-product" productId="synthetic-product" loggedIn variants={[variant]} />));
  expect(container.querySelector('label')?.textContent).toContain(title);
  expect(container.textContent).not.toMatch(/\[object Object\]|279|supplier-only|private-provenance/);

  const line = { id: 'line', productId: 'synthetic-product', variantId: variant.id, productName: 'Test plan', productImage: '',
    requiresShipping: false, variantName: variant.name, variantAttributes: attributes, price: 17.25, subtotal: 17.25, quantity: 1, maxQuantity: 4 };
  await act(async () => root.render(<CheckoutSummary locale="en" currency="USD" quote={null} shippingOptionId=""
    cart={{ items: [line], itemCount: 1, subtotal: 17.25 }} />));
  expect(container.textContent).toContain(title);
  expect(container.textContent).not.toMatch(/\[object Object\]|279|supplier-only|private-provenance/);

  const invalid = { ...line, variantAttributes: { ...attributes, esim: { ...attributes.esim, destinations: ['internal'] } } };
  await act(async () => root.render(<CheckoutSummary locale="zh-Hans" currency="USD" quote={null} shippingOptionId=""
    cart={{ items: [invalid], itemCount: 1, subtotal: 17.25 }} />));
  expect(container.textContent).toContain(variant.name);
  expect(container.textContent).not.toMatch(/\[object Object\]|internal|279|supplier-only|private-provenance/);
});

it('distinguishes ordinary product choices without exposing operational attributes', async () => {
  const variant = { ...variants[0], attributes: { Size: 42, Colour: 'Navy', provider: 'internal reference', private: { id: 'hidden' } } };
  await act(async () => root.render(<VariantPicker locale="en" currency="USD" labels={storefrontMessages('en').product}
    slug="synthetic-product" productId="synthetic-product" loggedIn variants={[variant]} />));
  expect(container.querySelector('label')?.textContent).toContain('Size: 42 / Colour: Navy');
  expect(container.textContent).not.toMatch(/internal reference|hidden|\[object Object\]/);
});

describe('branded direct checkout', () => {
  it('does not offer active purchase controls until the server markup becomes interactive', async () => {
    const picker = <VariantPicker locale="en" currency="USD" labels={storefrontMessages('en').product}
      slug="synthetic-product" productId="synthetic-product" loggedIn={false} guestAllowed
      variants={variants} buyNowLabel={label} />;
    await act(async () => root.unmount());
    container.innerHTML = renderToString(picker);
    const actions = ['Continue as a guest', storefrontMessages('en').product.addToCart, label];
    for (const action of actions) expect(button(action)?.disabled).toBe(true);
    const onRecoverableError = vi.fn();
    await act(async () => { root = hydrateRoot(container, picker, { onRecoverableError }); });
    for (const action of actions) expect(button(action)?.disabled).toBe(false);
    expect(onRecoverableError).not.toHaveBeenCalled();
  });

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
