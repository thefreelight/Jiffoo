import '../app/globals.css';
import { headers } from 'next/headers';
import { isShopLocale } from '@/lib/locale';
import { shopBootstrap } from '@/lib/server-bootstrap';
import { DocumentShell } from './document-shell';
import { storefrontBrand } from 'storefront-build-brand';

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const routeLocale = (await headers()).get('x-shop-locale');
  const { context, theme } = await shopBootstrap();
  const locale = routeLocale && isShopLocale(routeLocale) ? routeLocale : context.defaultLocale;
  const brand = storefrontBrand.id === 'default' ? undefined : storefrontBrand.id;
  return <DocumentShell locale={locale} darkAvailable={theme?.darkAvailable ?? false}
    brand={brand} baseBrand={theme ? undefined : brand}><title>{context.storeName}</title>{children}</DocumentShell>;
}
