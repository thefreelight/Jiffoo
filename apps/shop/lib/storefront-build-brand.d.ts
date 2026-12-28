declare module 'storefront-build-brand' {
  export const storefrontBrand: import('./storefront-brand').StorefrontBrand;
}

declare module 'storefront-build-presentation' {
  export const renderBrandPage: import('./storefront-page').StorefrontPageRenderer | undefined;
}
