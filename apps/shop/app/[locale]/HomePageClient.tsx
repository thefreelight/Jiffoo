/**
 * Home Page for Shop Application
 *
 * Renders the theme-provided HomePage component with i18n support.
 * If a Theme Pack provides a home template, it will be rendered via TemplateRenderer.
 */

'use client';

import * as React from 'react';

import { useShopTheme } from '@/lib/themes/provider';
import { useCartStore } from '@/store/cart';
import { useToast } from '@/hooks/use-toast';
import { ProductService } from '@/services/product.service';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { useT } from 'shared/src/i18n/react';
import { TemplateRenderer } from '@/lib/theme-pack';
import { PersonalizedRecommendations } from '@/components/recommendations/PersonalizedRecommendations';
import { useThemePackOptional } from '@/lib/theme-pack/runtime';
import { shouldRenderDefaultRecommendations } from '@/lib/theme-pack/rendering-mode';

export default function HomePageClient() {
  const { theme, config, isLoading } = useShopTheme();
  const nav = useLocalizedNavigation();
  const t = useT();
  const themePack = useThemePackOptional();
  const renderDefaultRecommendations = shouldRenderDefaultRecommendations(themePack?.manifest);

  // Helper function for translations with fallback
  const getText = (key: string, fallback: string): string => {
    return t ? t(key) : fallback;
  };

  // Navigation callback - preserves locale
  const handleNavigate = (path: string) => {
    nav.push(path);
  };

  // A card ordered from the home page (2026-12): added to the cart, then straight to checkout — the way the
  // catalog's Buy Now does it, so the shopper does not detour through the cart or the card's own page.
  // The callback keeps one identity for the theme's memoised home page: what it reads lives in a ref.
  const { addToCart } = useCartStore();
  const { toast } = useToast();
  const latest = React.useRef({ nav, toast, t });
  latest.current = { nav, toast, t };
  const handleAddToCart = React.useCallback(
    async (productId: string) => {
      const { nav: navigate, toast: notify, t: translate } = latest.current;
      const say = (key: string, fallback: string) => (translate ? translate(key) : fallback);
      try {
        const product = await ProductService.getProduct(productId, navigate.locale);
        const variantId = product.variants?.find((variant) => variant.isActive)?.id ?? product.variants?.[0]?.id;
        if (!variantId) {
          throw new Error(say('shop.cart.addFailed', 'No available SKU for this product'));
        }
        await addToCart(productId, 1, variantId);
        navigate.push('/checkout');
      } catch (err) {
        console.error('Failed to add product to cart:', err);
        notify({
          title: say('shop.cart.addFailed', 'Failed to add item'),
          description: err instanceof Error ? err.message : say('common.errors.unknown', 'Unknown error'),
          variant: 'destructive',
        });
        throw err;
      }
    },
    [addToCart],
  );

  // Simplified loading state: no full screen, use local skeleton
  // ThemeProvider already handles main loading UI
  if (isLoading && !theme) {
    return (
      <div className="container mx-auto px-4 py-8">
        <div className="animate-pulse space-y-6">
          <div className="h-96 bg-gray-200 rounded-lg"></div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="h-64 bg-gray-200 rounded-lg"></div>
            <div className="h-64 bg-gray-200 rounded-lg"></div>
            <div className="h-64 bg-gray-200 rounded-lg"></div>
          </div>
        </div>
      </div>
    );
  }

  // If theme component is unavailable, use NotFound fallback
  if (!theme?.components?.HomePage) {
    const NotFoundComponent = theme?.components?.NotFound;
    if (NotFoundComponent) {
      return (
        <NotFoundComponent
          route="/"
          message={getText('common.errors.componentUnavailable', 'Home page component unavailable')}
          config={config}
          onGoHome={() => handleNavigate('/')}
          t={t}
        />
      );
    }

    // Final fallback
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-red-600">{getText('common.errors.themeUnavailable', 'Theme Component Unavailable')}</h1>
          <p className="mt-2 text-sm text-gray-600">{getText('common.errors.componentUnavailable', 'Unable to load home page component')}</p>
        </div>
      </div>
    );
  }

  // Render with theme component
  const HomePageComponent = theme.components.HomePage;
  const defaultHomePage = (
    <>
      <HomePageComponent config={config} onAddToCart={handleAddToCart} onNavigate={handleNavigate} locale={nav.locale} t={t} />
      {renderDefaultRecommendations ? (
        <div className="container mx-auto px-4">
          <PersonalizedRecommendations limit={8} />
        </div>
      ) : null}
    </>
  );

  // Use TemplateRenderer: if Theme Pack provides home.json template, render it; otherwise fallback to default
  return <TemplateRenderer page="home" fallback={defaultHomePage} />;
}
