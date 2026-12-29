import type { ComponentType, ReactNode } from 'react';
import type { ShopLocale } from './locale';

export type BrandLocaleProps = { locale: ShopLocale };
export type BrandHomeProps = BrandLocaleProps & {
  currency: string;
  products: ReadonlyArray<{ slug: string; name: string; price: number }>;
};

export type StorefrontBrand = {
  id: string;
  mark?: ComponentType;
  HomeIntroduction?: ComponentType<BrandHomeProps>;
  Navigation?: ComponentType<BrandLocaleProps>;
  FooterContent?: ComponentType<BrandLocaleProps>;
  ContentPages?: ReadonlyMap<string, (props: BrandLocaleProps) => ReactNode>;
  productArt?: (product: { slug: string }) => ReactNode;
  buyNowLabel?: (locale: ShopLocale) => string;
};
