/**
 * Product Detail Page for Shop Application
 *
 * Server component that generates SEO metadata and structured data.
 * Renders ProductDetailClient for interactive functionality.
 */

import type { Metadata } from 'next';
import { cache } from 'react';
import { notFound } from 'next/navigation';
import { breadcrumbLabel, displayProductTitle, generateBreadcrumbStructuredData, generateProductMetaTags, generateProductStructuredData, generateMetaTitle } from '@/lib/seo-utils';
import { generateMetadata as generateSeoMetadata } from '@/components/seo/SeoHead';
import { buildServerApiUrl, resolvePublicOrigin } from '@/lib/server-api-url';
import { fetchStoreName } from '@/lib/seo/store-context';
import {
  applySeoOverrideToMetadata,
  fetchSeoOverride,
  mergeJsonLdPreservingReviews,
} from '@/lib/seo/plugin-overrides';
import { storeDefaultLocale, storeLocales } from '@/lib/store-locales';
import type { ApiResponse, ShopProductDetailDTO } from 'shared';
import ProductDetailClient from './ProductDetailClient';
import { CoreRelatedProducts, CoreThemeSections } from '@/components/core-theme-sections';
import { getSelfHostedTheme } from '@/lib/self-hosted-theme';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';

interface ProductPageProps {
  params: Promise<{
    id: string;
    locale: string;
  }>;
}

type ShopProduct = ShopProductDetailDTO & { categorySlug?: string | null };

async function getServerProduct(id: string, locale: string): Promise<ShopProduct> {
  const fetchJson = async (path: string) => {
    const url = new URL(await buildServerApiUrl(path));
    url.searchParams.set('locale', locale);

    const response = await fetch(url.toString(), {
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        'X-App-Type': 'shop',
        'X-Client-Version': '1.0.0',
      },
    });

    let payload: ApiResponse<ShopProduct> | null = null;
    try {
      payload = await response.json() as ApiResponse<ShopProduct>;
    } catch {
      payload = null;
    }

    return { response, payload };
  };

  const primary = await fetchJson(`/products/${id}`);
  if (primary.response.ok && primary.payload?.success && primary.payload.data) {
    return primary.payload.data;
  }

  const fallback = await fetchJson('/products');
  const fallbackItems = fallback.payload?.success && fallback.payload.data
    ? (fallback.payload.data as { items?: ShopProduct[] }).items || []
    : [];
  const matchedProduct = fallbackItems.find((product) => product.id === id);
  if (matchedProduct) {
    return matchedProduct;
  }

  throw new Error(
    primary.payload?.error?.message ||
    fallback.payload?.error?.message ||
    `Failed to fetch product ${id}`
  );
}

// Metadata and the page body each need the product and any live SEO override: one request per render.
const loadProduct = cache(getServerProduct);
const loadProductSeoOverride = cache((id: string, locale: string, origin: string) =>
  fetchSeoOverride({ entityType: 'product', entityId: id, locale, origin }),
);

/**
 * Generate metadata for the product detail page
 * This function is called by Next.js to generate <head> tags
 */
export async function generateMetadata({ params }: ProductPageProps): Promise<Metadata> {
  try {
    const resolvedParams = await params;
    const product = await loadProduct(resolvedParams.id, resolvedParams.locale);
    const publicOrigin = await resolvePublicOrigin();
    const siteName = (await fetchStoreName(publicOrigin)) ?? 'Jiffoo';

    // Product URLs are locale-prefixed (/…/{locale}/products/{id}), so the
    // canonical must carry the same prefix — every language version
    // self-canonicalizes and cross-links its siblings via hreflang.
    const productPath = `/${resolvedParams.locale}/products/${resolvedParams.id}`;

    // Get image URL - use first image if available
    const imageUrl = product.images && product.images.length > 0
      ? product.images[0]
      : undefined;

    // Generate meta tags using SEO utilities
    const metaTags = generateProductMetaTags({
      name: product.name,
      description: product.description || '',
      slug: resolvedParams.id,
      path: productPath,
      baseUrl: publicOrigin,
      imageUrl,
      price: product.price,
      currency: 'USD',
    });

    // Keyword-first product title with the store brand suffix (unique per
    // page; the brand is omitted when the name already contains it).
    const title = generateMetaTitle(metaTags.title, siteName);

    const locales = storeLocales();
    const alternates: Record<string, string> = {
      ...Object.fromEntries(
        locales.map((locale) => [
          locale,
          new URL(`/${locale}/products/${resolvedParams.id}`, publicOrigin).toString(),
        ])
      ),
      // The page for visitors in a language the store does not offer is the store's own default.
      'x-default': new URL(`/${storeDefaultLocale(locales)}/products/${resolvedParams.id}`, publicOrigin).toString(),
    };

    // Convert to Next.js Metadata format
    const metadata = generateSeoMetadata(
      { ...metaTags, title },
      { siteName, locale: resolvedParams.locale, alternates }
    );
    // The brand is already in this title once; the layout's template must not add it again.
    metadata.title = { absolute: title };
    const override = await loadProductSeoOverride(resolvedParams.id, resolvedParams.locale, publicOrigin);
    return applySeoOverrideToMetadata(metadata, override);
  } catch (error) {
    // A product that cannot be loaded must not stay in the index under a generic title.
    return {
      title: 'Product Not Found',
      description: 'The requested product could not be found.',
      robots: { index: false, follow: true },
    };
  }
}

/**
 * Product Detail Page Component
 * Fetches product data server-side and renders client component
 */
export default async function ProductPage({ params }: ProductPageProps) {
  const resolvedParams = await params;
  const coreTheme = isSelfHostedShop() ? await getSelfHostedTheme(resolvedParams.locale) : null;
  const publicOrigin = await resolvePublicOrigin();
  const siteName = (await fetchStoreName(publicOrigin)) ?? 'Jiffoo';

  let product;
  try {
    product = await loadProduct(resolvedParams.id, resolvedParams.locale);
  } catch (error) {
    // If product not found, show 404
    notFound();
  }

  // Determine product availability status
  const availability = product.stock && product.stock > 0 ? 'InStock' : 'OutOfStock';

  // Get image URL - use first image if available
  const imageUrl = product.images && product.images.length > 0
    ? product.images[0]
    : undefined;

  const productPath = `/${resolvedParams.locale}/products/${resolvedParams.id}`;
  const sku = product.variants?.find((variant) => variant.skuCode)?.skuCode ?? undefined;

  // Structured data for the product, and the trail that leads to it (Home → Products → product).
  const baseStructuredData = generateProductStructuredData({
    name: product.name,
    description: product.description || '',
    slug: resolvedParams.id,
    path: productPath,
    baseUrl: publicOrigin,
    imageUrl,
    price: product.price,
    currency: 'USD',
    availability,
    brand: siteName,
    sku,
  });
  const override = await loadProductSeoOverride(resolvedParams.id, resolvedParams.locale, publicOrigin);
  const structuredData = override?.structuredData
    ? mergeJsonLdPreservingReviews(baseStructuredData, override.structuredData)
    : baseStructuredData;
  const breadcrumb = generateBreadcrumbStructuredData([
    { name: breadcrumbLabel(resolvedParams.locale, 'home'), url: new URL(`/${resolvedParams.locale}`, publicOrigin).toString() },
    { name: breadcrumbLabel(resolvedParams.locale, 'products'), url: new URL(`/${resolvedParams.locale}/products`, publicOrigin).toString() },
    { name: displayProductTitle(product.name), url: new URL(productPath, publicOrigin).toString() },
  ]);

  return (
    <>
      {/* JSON-LD Structured Data */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: structuredData }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: breadcrumb }}
      />

      {/* Render client component for interactivity */}
      {coreTheme ? <div data-core-product-gallery={coreTheme.layout.pages.product.gallery}>
        <ProductDetailClient product={product} locale={resolvedParams.locale} />
      </div> : <ProductDetailClient product={product} locale={resolvedParams.locale} />}
      {coreTheme?.layout.pages.product.showRelatedProducts && product.categorySlug &&
        <CoreRelatedProducts locale={resolvedParams.locale} categorySlug={product.categorySlug} productId={product.id} />}
      {coreTheme && <CoreThemeSections sections={coreTheme.layout.slots['product.bottom']} locale={resolvedParams.locale} />}
    </>
  );
}
