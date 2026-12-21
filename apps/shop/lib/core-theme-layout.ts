import type { SECTION_TYPES } from 'shared/src/extensions/theme-contract';

export type CoreThemeSection = {
  id: string;
  type: typeof SECTION_TYPES[number];
  settings: Record<string, unknown>;
};

export type CoreThemeLayout = {
  header: { variant: 'logo-left' | 'logo-center'; menu: 'inline' | 'drawer'; showSearch: boolean };
  footer: { columns: Array<{ title: string; text: string; links: Array<{ label: string; href: string }> }> };
  pages: {
    home: { sections: CoreThemeSection[] };
    category: { columns: number; showFilters: boolean };
    product: { gallery: 'left' | 'right'; showRelatedProducts: boolean };
  };
  slots: Record<'category.top' | 'category.bottom' | 'product.bottom', CoreThemeSection[]>;
};

export function coreThemeHref(locale: string, raw: unknown): string | undefined {
  if (typeof raw !== 'string' || /[\\\u0000-\u0020]/.test(raw)) return undefined;
  if (raw.startsWith('/') && !raw.startsWith('//')) {
    return /^\/(?:en|zh-Hans|zh-Hant|ja|ko|fr|de)(?:\/|$)/.test(raw) ? raw : `/${locale}${raw}`;
  }
  if (!raw.startsWith('https://')) return undefined;
  try {
    const url = new URL(raw);
    return !url.username && !url.password ? url.href : undefined;
  } catch { return undefined; }
}

export function coreThemeImage(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.includes('..')) return undefined;
  return /^\/api\/v1\/themes\/[a-z0-9-]+\/[a-f0-9]{64}\/assets\/[a-zA-Z0-9_/-]+\.(?:png|jpe?g|webp)$/.test(raw) ||
    /^\/uploads\/products\/[a-f0-9]{64}\/(?:original|thumb|medium|large)\.(?:jpg|png|webp)$/.test(raw) ? raw : undefined;
}
