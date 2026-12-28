import type { JSX } from 'react';
import { renderBrandPage } from 'storefront-build-presentation';
import type { StorefrontPageProps } from '@/lib/storefront-page';

export function renderStorefrontPage(page: StorefrontPageProps, corePage: JSX.Element): JSX.Element {
  return renderBrandPage?.(page) ?? corePage;
}
