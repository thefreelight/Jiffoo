'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Product } from '@/lib/catalog';
import { formatPrice } from '@/lib/price';
import type { ShopLocale } from '@/lib/locale';
import { availabilityFetch, useShopAvailability } from '@/lib/client-availability';
import { storefrontMessages } from '@/lib/storefront-messages';
import { useCartUI } from '@/lib/cart-ui';
import { productSelectionPath, selectProductVariant } from '@/lib/product-selection';
import { variantOptionLabel } from '@/lib/variant-label';
import { useHydrated } from '@/lib/use-hydrated';
import { QuantityStepper } from './quantity-stepper';
import { guestCopy, startGuestCart } from './guest-checkout-actions';

export function VariantPicker({ variants, locale, currency, labels, productId, slug, loggedIn, guestAllowed = false, requestedVariant, buyNowLabel }: {
  variants: NonNullable<Product['variants']>;
  locale: ShopLocale;
  currency: string;
  labels: { variants: string; stock: string; outOfStock: string; sku: string; quantity: string; addToCart: string; stockAvailable: string };
  productId: string;
  slug: string;
  loggedIn: boolean;
  guestAllowed?: boolean;
  requestedVariant?: string;
  buyNowLabel?: string;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState(requestedVariant);
  const [quantity, setQuantity] = useState(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const availability = useShopAvailability(locale);
  const hydrated = useHydrated();
  const controlsDisabled = !hydrated || busy || availability.blocked;
  const t = storefrontMessages(locale);
  const added = useCartUI((state) => state.added);
  const current = selectProductVariant(variants, selected);
  const stock = current?.stock ?? 0;
  if (!variants.length) return null;
  function choose(variantId: string) {
    setSelected(variantId);
    setQuantity(1);
    setError('');
    const url = new URL(window.location.href);
    url.searchParams.set('variant', variantId);
    window.history.replaceState(null, '', url);
  }
  async function add(intent: 'cart' | 'guest-cart' | 'checkout') {
    if (!current || current.stock < quantity || submitting.current || availability.blocked) return;
    const asGuest = intent === 'guest-cart';
    availability.clear();
    if (!loggedIn && !asGuest) {
      router.push(`/${locale}/login?next=${encodeURIComponent(productSelectionPath(locale, slug, current.id))}`);
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError('');
    let leavingForCheckout = false;
    try {
      const request = () => availabilityFetch('/bff/cart/items', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId, variantId: current.id, quantity }),
      });
      let response = await request();
      if (asGuest && response.status === 401) { await startGuestCart(); response = await request(); }
      const body = await response.json();
      if (response.ok) {
        if (intent === 'checkout') {
          router.push(`/${locale}/checkout`);
          leavingForCheckout = true;
          return;
        }
        const refreshed = await availabilityFetch('/bff/cart', { cache: 'no-store' });
        if (!refreshed.ok) { setError(t.shop.error); return; }
        const cart = (await refreshed.json()).data;
        added(current.name, cart.itemCount);
        if (asGuest) router.push(`/${locale}/cart`);
      }
      else if (body.error?.code === 'ADMIN_ACCOUNT_NOT_FOR_SHOP') setError(storefrontMessages(locale).account.adminAccountNotForShop);
      else if (body.error?.code === 'INSUFFICIENT_STOCK') setError(`${labels.stockAvailable} ${body.error.details?.availableQuantity}`);
      else setError(t.shop.error);
    } catch (error) {
      if (availability.capture(error)) return;
      setError(t.shop.error);
    } finally {
      if (!leavingForCheckout) {
        submitting.current = false;
        setBusy(false);
      }
    }
  }
  return (
    <section className="space-y-4">
      {current && <p data-product-price className="text-2xl font-semibold">{formatPrice(current.salePrice, locale, currency)}</p>}
      {current?.skuCode && <p className="text-xs text-subtle">{labels.sku}: <code className="font-mono">{current.skuCode}</code></p>}
      <fieldset>
        <legend className="mb-2 text-sm font-semibold">{labels.variants}</legend>
        <div className="flex flex-wrap gap-2">
          {variants.map((variant) => (
            <label key={variant.id} className="cursor-pointer">
              <input
                type="radio"
                name="variant"
                value={variant.id}
                checked={current?.id === variant.id}
                disabled={variant.stock < 1 || controlsDisabled}
                onChange={() => choose(variant.id)}
                className="peer sr-only"
              />
              <span className="inline-block rounded-md border border-line px-3 py-2 text-sm peer-checked:border-action peer-checked:ring-1 peer-checked:ring-action peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-action peer-disabled:cursor-not-allowed peer-disabled:text-subtle peer-disabled:line-through">
                {variantOptionLabel(variant.name, variant.attributes, locale)}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      {current && <p className={`text-sm ${stock > 5 ? 'text-[var(--shop-extras-success)]' : stock > 0 ? 'text-[var(--shop-core-attention)]' : 'text-subtle'}`}>{stock > 5 ? labels.stock : stock > 0 ? t.shop.lowStock.replace('{count}', String(stock)) : t.shop.soldOut}</p>}
      {!current && <p role="alert" className="rounded-md border border-[var(--shop-core-destructive-line)] bg-[var(--shop-core-destructive-soft)] p-3 text-sm">{t.shop.variantSoldOut}</p>}
      <div className={buyNowLabel ? 'flex flex-wrap items-center gap-2.5' : 'flex items-center gap-2.5'}>
      <QuantityStepper value={quantity} max={stock} disabled={controlsDisabled} locale={locale} onChange={setQuantity} />
      {!loggedIn && guestAllowed && <button type="button" disabled={controlsDisabled || stock < quantity}
        onClick={() => void add('guest-cart')} className="rounded border border-line px-4 py-2 disabled:opacity-45">{guestCopy[locale].guest}</button>}
      <button type="button" onClick={() => void add('cart')} aria-busy={!hydrated || busy} disabled={controlsDisabled || stock < quantity}
        className="flex h-12 min-w-0 flex-1 items-center justify-center rounded-md bg-action px-5 text-action-ink disabled:opacity-45">{current && stock < 1 ? t.shop.soldOut : labels.addToCart}</button>
      </div>
      {buyNowLabel && <button type="button" onClick={() => void add('checkout')} aria-busy={!hydrated || busy} disabled={controlsDisabled || stock < quantity}
        className="min-h-12 w-full rounded-md border border-action px-5 font-medium text-action disabled:opacity-45">{buyNowLabel}</button>}
      {(availability.message || error) && <p role="alert" className="text-sm text-destructive">{availability.message || error}</p>}
    </section>
  );
}
