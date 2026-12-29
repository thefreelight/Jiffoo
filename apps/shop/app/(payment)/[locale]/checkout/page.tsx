import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { PURCHASE_ORIGIN_COOKIE, purchaseOriginId } from '@/lib/auth-contract';
import { requireLocale } from '@/lib/catalog';
import { accountProfile } from '@/lib/server-account';
import { customerCart, customerData, guestCart } from '@/lib/server-checkout';
import { normalizeAddressBook } from '@/lib/address-book';
import { CheckoutView } from '@/components/checkout-view';
import { localizedCountries } from '@/lib/countries';

export default async function CheckoutPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale, context } = await requireLocale((await params).locale);
  const profile = await accountProfile();
  if (!profile && !context.guestCheckoutEnabled) redirect(`/${locale}/login?next=${encodeURIComponent(`/${locale}/checkout`)}`);
  const cart = profile ? await customerCart() : await guestCart();
  if (!cart?.items.length) redirect(`/${locale}/cart`);
  const book = profile ? await customerData<Parameters<typeof normalizeAddressBook>[0]>('/account/addresses') : null;
  const countries = localizedCountries(locale);
  const pluginPurchaseOriginId = purchaseOriginId((await cookies()).get(PURCHASE_ORIGIN_COOKIE)?.value);
  return <CheckoutView cart={cart} locale={locale} address={null} book={book ? normalizeAddressBook(book) : undefined} countries={countries}
    requiredCountries={context.checkoutCountriesRequireStatePostal ?? []} email={profile?.email ?? ''} currency={context.currency}
    guest={!profile} pluginPurchaseOriginId={profile ? pluginPurchaseOriginId : undefined} />;
}
