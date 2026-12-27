import type { ShopLocale } from './locale';

export function selectProductVariant<T extends { id: string; stock: number }>(
  variants: readonly T[], requested?: string,
): T | undefined {
  if (requested === undefined) return variants.find(variant => variant.stock > 0) ?? variants[0];
  return variants.find(variant => variant.id === requested && variant.stock > 0);
}

export function productSelectionPath(locale: ShopLocale, slug: string, variantId: string): string {
  return `/${locale}/products/${encodeURIComponent(slug)}?${new URLSearchParams({ variant: variantId })}`;
}
