import { notFound } from 'next/navigation';
import { headers } from 'next/headers';
import { isPaymentPath } from '@/lib/payment-csp';
import { CheckoutHeader } from './checkout-header';
import { Header } from '@/components/header';
import { isShopLocale } from '@/lib/locale';
import { shopBootstrap } from '@/lib/server-bootstrap';
import { themeStyle } from '@/lib/theme-style';
import { Footer } from '@/components/footer';
import type { StoreContext, Category } from '@/lib/catalog';
import type { ShopTheme } from '@/lib/theme';
import type { ShopLocale } from '@/lib/locale';
import { CartSheet } from './cart-sheet';
import { SectionRenderer } from './theme-sections';
import type { Cart } from '@/lib/checkout-types';
import { storefrontBrand } from 'storefront-build-brand';

export default async function LocaleLayout({ children, params }: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  if (!isShopLocale(locale)) notFound();
  const { context, theme, navigation, profile, cart } = await shopBootstrap();
  if (!isShopLocale(locale) || !context.supportedLocales.includes(locale)) notFound();
  const path = (await headers()).get('x-shop-return-path')?.split('?')[0] ?? '/';
  const payment = isPaymentPath(path) && !path.endsWith('/cancel');
  return <ThemeShell context={context} locale={locale} navigation={navigation} theme={theme}
    loggedIn={!!profile} cartCount={cart?.itemCount ?? 0} initialCart={cart} payment={payment}>{children}</ThemeShell>;
}

export function ThemeShell({ context, locale, navigation, theme, loggedIn, cartCount, initialCart, children, payment = false }: {
  context: StoreContext; locale: ShopLocale; navigation: Category[]; theme: ShopTheme | null;
  loggedIn: boolean; cartCount: number; initialCart?: Cart | null; children?: React.ReactNode;
  payment?: boolean;
}) {
  if (payment) return <><style data-shop-theme="" dangerouslySetInnerHTML={{ __html: themeStyle(theme) }} /><CheckoutHeader context={context} locale={locale} />{children}</>;
  const { Navigation, FooterContent } = storefrontBrand;
  return <>
    <style data-shop-theme="" dangerouslySetInnerHTML={{ __html: themeStyle(theme) }} />
    {theme?.layout.pages.home.sections.filter((section) => section.type === 'announcement-bar').map((section) =>
      <SectionRenderer key={section.id} section={section} data={{ locale, currency: context.currency, groups: navigation, items: [] }} />)}
    <Header context={context} locale={locale} categories={navigation} loggedIn={loggedIn}
      cartCount={cartCount} options={theme?.layout.header} />
    {Navigation && <Navigation locale={locale} />}
    {children}
    {FooterContent && <FooterContent locale={locale} />}
    <Footer locale={locale} columns={theme?.layout.footer.columns ?? []} />
    <CartSheet locale={locale} currency={context.currency} loggedIn={loggedIn} initial={initialCart} />
  </>;
}
