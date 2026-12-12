/**
 * Public page SEO metadata generator.
 *
 * Centralises title / description / canonical / hreflang / OG locale for the
 * indexable marketing pages. Each server wrapper page calls the shared helper
 * to emit a consistent, locale-aware Metadata object.
 */

import type { Metadata } from 'next';
import { storeDefaultLocale, storeLocales } from '@/lib/store-locales';

/* ------------------------------------------------------------------ */
/*  Per-page, per-locale content map                                   */
/* ------------------------------------------------------------------ */

const PAGE_META = {
  // The rules page reads the promotion the store runs, so its title and description say nothing about a
  // sale: a number written here outlived the Black Friday sale it described.
  blackfriday: {
    en: {
      title: '{brand} Campaign – Rules and Offers',
      description: 'The sale {brand} is running now: when it runs, what it takes off and which products are in it.',
    },
    'zh-Hant': {
      title: '{brand} 活動 — 活動規則與優惠',
      description: '{brand} 目前進行中的促銷活動：活動時間、優惠內容與參與商品。',
    },
  },
  home: {
    en: {
      title: '{brand} – One Card, Connected to Your World',
      description:
        '{brand} is a physical eSIM card for global travelers. 200+ countries and regions, flexible plans, effortless management.',
    },
    'zh-Hant': {
      title: '{brand} – 一張卡，連接你的世界',
      description:
        '{brand} 為全球旅行者打造的實體 eSIM 卡。支援 200+ 國家和地區，靈活套餐，輕鬆管理。',
    },
    jsonLd: true,
  },
  pricing: {
    en: {
      title: 'Plans & Pricing',
      description:
        'Compare {brand} plans and find the right connectivity option for your next trip.',
    },
    'zh-Hant': {
      title: '套餐與定價',
      description:
        '比較 {brand} 套餐，為你的下一次旅行選擇合適的連接方案。',
    },
  },
  contact: {
    en: {
      title: 'Contact Us',
      description:
        'Get in touch with the {brand} team — activation help, plan questions, and 24/7 global support.',
    },
    'zh-Hant': {
      title: '聯絡我們',
      description:
        '聯絡 {brand} 團隊——啟用協助、套餐問題，以及 24/7 全球支援。',
    },
  },
  help: {
    en: {
      title: 'Help Center',
      description:
        'Learn how to install eSIM profiles, manage plans per card, and switch destinations in the {brand} app.',
    },
    'zh-Hant': {
      title: '幫助中心',
      description:
        '了解如何在 {brand} App 中安裝 eSIM、按卡片管理套餐，並隨時切換目的地。',
    },
  },
  privacy: {
    en: {
      title: 'Privacy Policy',
      description:
        'How {brand} collects, uses, and protects the account and order information required to operate the service.',
    },
    'zh-Hant': {
      title: '隱私權政策',
      description:
        '{brand} 如何收集、使用和保護營運服務所需的帳戶與訂單資訊。',
    },
  },
  terms: {
    en: {
      title: 'Terms of Service',
      description:
        'Clear terms covering purchases, payments, eSIM activation, and acceptable use of {brand} services.',
    },
    'zh-Hant': {
      title: '服務條款',
      description:
        '涵蓋購買、付款、eSIM 啟用與 {brand} 服務合理使用的明確條款。',
    },
  },
  'how-it-works': {
    en: {
      title: 'How It Works',
      description:
        'Connect the {brand} card, add an eSIM plan, and switch destinations — from the card to a connected world.',
    },
    'zh-Hant': {
      title: '運作方式',
      description:
        '連接 {brand} 卡片、添加 eSIM 套餐並切換目的地——從一張卡到連接世界。',
    },
  },
  products: {
    en: {
      title: 'All {brand} products',
      description: 'Every plan and product {brand} offers, in one place.',
    },
    'zh-Hant': {
      title: '全部 {brand} 產品',
      description: '{brand} 的所有套餐與產品，一目了然。',
    },
  },
  'download/app': {
    en: {
      title: 'Get the {brand} App',
      description:
        'Download the {brand} app for iOS and Android — activate your card over Bluetooth, install eSIM profiles, and track data on the go.',
    },
    'zh-Hant': {
      title: '取得 {brand} App',
      description:
        '下載 {brand} iOS 與 Android App——藍牙啟用您的卡片、安裝 eSIM 配置檔，隨時掌握數據用量。',
    },
  },
  sale: {
    en: {
      title: '{brand} Campaign – Rules and Offers',
      description: 'The sale {brand} is running now: when it runs, what it takes off and which products are in it.',
    },
    'zh-Hant': {
      title: '{brand} 活動 — 活動規則與優惠',
      description: '{brand} 目前進行中的促銷活動：活動時間、優惠內容與參與商品。',
    },
  },
} satisfies Record<string, { en: { title: string; description: string }; 'zh-Hant': { title: string; description: string }; jsonLd?: boolean }>;

export type PageRoute = keyof typeof PAGE_META;

/** Resolved page copy for one route, `{brand}` already filled in. */
export interface PageCopy {
  title: string;
  description: string;
}

const OG_LOCALES: Record<string, string> = {
  en: 'en_US',
  'zh-Hans': 'zh_CN',
  'zh-Hant': 'zh_TW',
  ja: 'ja_JP',
  ko: 'ko_KR',
  fr: 'fr_FR',
  de: 'de_DE',
};

/** Open Graph language code for a storefront locale. */
export function ogLocale(locale: string): string {
  return OG_LOCALES[locale] ?? 'en_US';
}

/** The icon a social network shows for the store: a theme family with its own keeps it. */
export function resolveSocialImagePath(themeSlug?: string | null): string {
  return themeSlug === 'bokmoo' || themeSlug === 'esim' ? '/bokmoo-icon-512x512.png' : '/icon-512x512.png';
}

/** Open Graph / Twitter share card dimensions per theme: BOKMOO ships a dedicated 1200x630 wide banner. */
export function resolveSocialImage(themeSlug?: string | null): { path: string; width: number; height: number } {
  if (themeSlug === 'bokmoo') {
    return { path: '/bokmoo-og-1200x630.png', width: 1200, height: 630 };
  }
  return { path: '/icon-512x512.png', width: 512, height: 512 };
}

/** The brand appears once in a title: the root layout appends " | brand", so a title that already names it is made absolute. */
export function titleWithBrandOnce(title: string, brand: string): Metadata['title'] {
  const named = brand.trim().toLowerCase();
  return named && title.toLowerCase().includes(named) ? { absolute: title } : title;
}

/* ------------------------------------------------------------------ */
/*  Public API                                                         */
/* ------------------------------------------------------------------ */

/**
 * `copy` is the active theme's own page copy for this route and locale (see
 * lib/seo/theme-page-copy.ts). Without it the defaults above apply, so a theme
 * that declares nothing renders exactly as before.
 */
export function generatePublicPageMetadata({
  route,
  locale,
  origin,
  brandName,
  copy,
  themeSlug,
}: {
  route: PageRoute;
  locale: string;
  origin: string;
  brandName?: string;
  copy?: PageCopy | null;
  themeSlug?: string | null;
}): Metadata {
  const meta = PAGE_META[route];
  const lang = locale === 'zh-Hant' ? 'zh-Hant' : 'en';
  const brand = brandName?.trim() || 'BOKMOO';
  const { title: rawTitle, description: rawDescription } = meta[lang]!;
  const title = (copy?.title || rawTitle).split('{brand}').join(brand);
  const description = (copy?.description || rawDescription).split('{brand}').join(brand);

  const base = new URL(origin);
  // The home page lives at /{locale} with no trailing slash: the server redirects /{locale}/ to it,
  // and a canonical or an hreflang target that redirects is a signal crawlers drop.
  const routePath = route === 'home' ? '' : `/${route}`;
  const urlPath = `/${locale}${routePath}`;
  const canonical = new URL(urlPath, base).toString();

  // hreflang names the locales this store offers, and only when there is a
  // choice to announce: a single-locale store has no alternate to send a crawler to.
  const offered = storeLocales();
  const pathFor = (offeredLocale: string) => new URL(`/${offeredLocale}${routePath}`, base).toString();
  const languages = offered.length > 1
    ? { ...Object.fromEntries(offered.map((offeredLocale) => [offeredLocale, pathFor(offeredLocale)])), 'x-default': pathFor(storeDefaultLocale(offered)) }
    : undefined;

  const socialImage = resolveSocialImage(themeSlug);
  const socialImageUrl = new URL(socialImage.path, base).toString();

  const metadata: Metadata = {
    title: titleWithBrandOnce(title, brand),
    description,
    alternates: {
      canonical,
      ...(languages ? { languages } : {}),
    },
    openGraph: {
      title,
      description,
      url: canonical,
      siteName: brandName || undefined,
      locale: ogLocale(locale),
      type: 'website',
      images: [{ url: socialImageUrl, width: socialImage.width, height: socialImage.height, alt: brandName || title }],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [socialImageUrl],
    },
  };

  return metadata;
}

/* ------------------------------------------------------------------ */
/*  JSON-LD (home page only)                                           */
/* ------------------------------------------------------------------ */

const DEFAULT_HOME_DESCRIPTION =
  'is a physical eSIM card for global travelers — 200+ countries and regions with flexible plans.';

/**
 * `description` is the home page's resolved description, so the structured data
 * says what the page actually shows instead of the core default.
 */
export function homeJsonLd(
  origin: string,
  brandName = 'BOKMOO',
  description = `${brandName} ${DEFAULT_HOME_DESCRIPTION}`,
  locale = 'en',
): string {
  const base = new URL(origin);
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    '@id': `${base.toString()}#website`,
    name: brandName,
    url: base.toString(),
    description,
    inLanguage: locale,
    potentialAction: {
      '@type': 'SearchAction',
      target: { '@type': 'EntryPoint', urlTemplate: new URL(`/${locale}/search?q={search_term_string}`, base).toString() },
      'query-input': 'required name=search_term_string',
    },
  });
}

export interface OrganizationDetails {
  /** Schema.org business type (e.g. OnlineStore, Organization, LocalBusiness). */
  businessType?: string;
  /** Storefront path of the logo, 512×512 or larger. */
  logo?: string;
  /** Profiles the store keeps up; only real ones. */
  sameAs?: string[];
  /** Customer support address. */
  email?: string;
  /** Customer support phone. */
  telephone?: string;
  /** Real operating city. */
  city?: string;
  /** Real operating country. */
  country?: string;
  /** Founding year (e.g. 2024). */
  foundingYear?: number;
  /** Store locales offered, for `availableLanguage`. */
  languages?: readonly string[];
}

export function organizationJsonLd(origin: string, brandName = 'BOKMOO', details: OrganizationDetails = {}): string {
  const base = new URL(origin);
  const languages = (details.languages ?? []).map((language) => language.split('-')[0]).filter(Boolean);
  const schemaType = details.businessType?.trim() || 'Organization';
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': schemaType,
    '@id': `${base.toString()}#organization`,
    name: brandName,
    url: base.toString(),
    logo: new URL(details.logo ?? '/icon-512x512.png', base).toString(),
    ...(details.foundingYear && Number.isInteger(details.foundingYear) ? { foundingDate: String(details.foundingYear) } : {}),
    ...(details.city || details.country
      ? {
          address: {
            '@type': 'PostalAddress',
            ...(details.city ? { addressLocality: details.city } : {}),
            ...(details.country ? { addressCountry: details.country } : {}),
          },
        }
      : {}),
    // An empty list says "this store is on no network", which is worse than saying nothing.
    ...(details.sameAs && details.sameAs.length > 0 ? { sameAs: details.sameAs } : {}),
    ...(details.email || details.telephone || languages.length
      ? {
          contactPoint: {
            '@type': 'ContactPoint',
            contactType: 'customer support',
            ...(details.email ? { email: details.email } : {}),
            ...(details.telephone ? { telephone: details.telephone } : {}),
            ...(languages.length ? { availableLanguage: [...new Set(languages)] } : {}),
          },
        }
      : {}),
  });
}

/**
 * One JSON-LD block for the home page. Two objects separated by a newline inside one
 * script are not JSON — the whole block is ignored — so both live in one `@graph`.
 * `<` is escaped so no value can close the script tag.
 */
export function homeStructuredData({
  origin,
  brandName,
  description,
  locale = 'en',
  organization,
}: {
  origin: string;
  brandName?: string;
  description?: string;
  locale?: string;
  organization?: OrganizationDetails;
}): string {
  const graph = [
    JSON.parse(homeJsonLd(origin, brandName, description, locale)),
    JSON.parse(organizationJsonLd(origin, brandName, organization)),
  ];
  return JSON.stringify({ '@context': 'https://schema.org', '@graph': graph }).replace(/</g, '\\u003c');
}
