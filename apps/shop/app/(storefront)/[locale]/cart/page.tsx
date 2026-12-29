import { redirect } from 'next/navigation';
import { productById, requireLocale } from '@/lib/catalog';
import { accountProfile } from '@/lib/server-account';
import { customerCart, guestCart } from '@/lib/server-checkout';
import { CartView } from '@/components/cart-view';
import { GuestCheckoutActions } from '@/components/guest-checkout-actions';

export default async function CartPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, context } = await requireLocale((await params).locale);
  const account = await accountProfile();
  if (!account && !context.guestCheckoutEnabled) redirect(`/${locale}/login?next=${encodeURIComponent(`/${locale}/cart`)}`);
  const [cart, guest] = await Promise.all([account ? customerCart() : guestCart(), account && context.guestCheckoutEnabled ? guestCart() : null]);
  if (!cart) return <GuestCheckoutActions locale={locale} />;
  const products = await Promise.all([...new Set(cart.items.map((line) => line.productId))].map(async (id) => [id, await productById(locale, id)] as const));
  const productLinks = Object.fromEntries(products.flatMap(([id, product]) => product ? [[id, `/${locale}/products/${encodeURIComponent(product.slug)}`]] : []));
  return <>{cart.revision && guest?.revision && guest.items.length > 0 && <GuestCheckoutActions locale={locale} merge={{ customerRevision: cart.revision, guestRevision: guest.revision }} />}
    <CartView key={`${cart.id}:${cart.revision}`} initial={cart} locale={locale} currency={context.currency} productLinks={productLinks} /></>;
}
