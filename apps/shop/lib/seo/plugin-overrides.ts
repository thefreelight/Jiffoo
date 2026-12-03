/**
 * Storefront consumer for the SEO Manager plugin's live runtime surfaces.
 *
 * Probing order matches `lib/seo/redirects.ts`:
 *   1. Native worker module surface (`/api/v1/plugins/seo/store/...`)
 *   2. Self-hosted Node plugin gateway (`/api/v1/extensions/plugin/seo/api/store/...`)
 *
 * Always fails open with a short TTL cache and tight timeout so a disabled
 * or unreachable SEO plugin can never degrade TTFB or break SSR rendering.
 */

import type { Metadata } from 'next';

export interface StorefrontSeoOverride {
  entityType: 'page' | 'product';
  entityId: string;
  locale: string;
  metaTitle?: string | null;
  metaDescription?: string | null;
  canonicalUrl?: string | null;
  robots?: string | null;
  ogTitle?: string | null;
  ogDescription?: string | null;
  ogImage?: string | null;
  structuredData?: unknown;
  hreflang?: unknown;
}

export interface StorefrontBrandProfile {
  organizationName?: string;
  businessType?: string;
  legalEntity?: string;
  foundingYear?: number;
  city?: string;
  country?: string;
  logoUrl?: string;
  supportEmail?: string;
  supportPhone?: string;
  socialProfiles?: string[];
}

export interface StorefrontRelatedLink {
  url: string;
  anchorText: string;
  template: string;
  reason: 'low-inlinks' | 'same-topic';
}

const CACHE_TTL_MS = 60_000;
const FETCH_TIMEOUT_MS = 1_500;
const MAX_CACHE_ENTRIES = 500;

interface CacheEntry<T> {
  expiresAt: number;
  value: T;
}

const overrideCache = new Map<string, CacheEntry<StorefrontSeoOverride | null>>();
const brandProfileCache = new Map<string, CacheEntry<StorefrontBrandProfile | null>>();

function setBoundedCache<T>(cache: Map<string, CacheEntry<T>>, key: string, value: T): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value });
}

export function clearSeoOverrideCaches(): void {
  overrideCache.clear();
  brandProfileCache.clear();
}

async function probeJson<T>(
  origin: string,
  suffix: string,
  fetchImpl: typeof fetch = fetch,
): Promise<T | null> {
  const candidates = [
    `${origin}/api/v1/plugins/seo/store${suffix}`,
    `${origin}/api/v1/extensions/plugin/seo/api/store${suffix}`,
  ];
  for (const url of candidates) {
    try {
      const response = await fetchImpl(url, {
        cache: 'no-store',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!response.ok) continue;
      const body = (await response.json()) as { success?: boolean; data?: T };
      if (body?.success === true && body.data !== undefined) {
        return body.data;
      }
    } catch {
      // Fail open on timeout or network error.
    }
  }
  return null;
}

export async function fetchSeoOverride(input: {
  entityType: 'page' | 'product';
  entityId: string;
  locale: string;
  origin: string;
  fetchImpl?: typeof fetch;
}): Promise<StorefrontSeoOverride | null> {
  const cleanOrigin = input.origin.replace(/\/+$/, '');
  const cacheKey = `${cleanOrigin}|${input.entityType}|${input.entityId}|${input.locale}`;
  const cached = overrideCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const qs = new URLSearchParams({
    entityType: input.entityType,
    entityId: input.entityId,
    locale: input.locale,
  });
  const data = await probeJson<StorefrontSeoOverride & { hasOverride?: boolean }>(
    cleanOrigin,
    `/effective?${qs.toString()}`,
    input.fetchImpl,
  );
  const value = data && data.hasOverride === true ? data : null;
  setBoundedCache(overrideCache, cacheKey, value);
  return value;
}

export async function fetchSeoBrandProfile(
  origin: string,
  fetchImpl?: typeof fetch,
): Promise<StorefrontBrandProfile | null> {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const cached = brandProfileCache.get(cleanOrigin);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }
  const data = await probeJson<StorefrontBrandProfile>(cleanOrigin, '/brand-profile', fetchImpl);
  const hasAny = Boolean(
    data &&
      (data.organizationName ||
        data.businessType ||
        data.logoUrl ||
        data.supportEmail ||
        (Array.isArray(data.socialProfiles) && data.socialProfiles.length > 0)),
  );
  const value = hasAny ? data : null;
  setBoundedCache(brandProfileCache, cleanOrigin, value);
  return value;
}

export async function fetchSeoRelatedLinks(input: {
  path: string;
  locale: string;
  origin: string;
  limit?: number;
  fetchImpl?: typeof fetch;
}): Promise<StorefrontRelatedLink[]> {
  const cleanOrigin = input.origin.replace(/\/+$/, '');
  const qs = new URLSearchParams({
    path: input.path,
    locale: input.locale,
    limit: String(input.limit ?? 5),
  });
  const data = await probeJson<{ items?: StorefrontRelatedLink[] }>(
    cleanOrigin,
    `/internal-links?${qs.toString()}`,
    input.fetchImpl,
  );
  return Array.isArray(data?.items) ? data.items : [];
}

/**
 * Applies a live SEO plugin override on top of Next.js Metadata without wiping
 * existing hreflang alternates or social defaults when override fields are null.
 */
export function applySeoOverrideToMetadata(
  base: Metadata,
  override: StorefrontSeoOverride | null,
): Metadata {
  if (!override) return base;
  const next: Metadata = { ...base };

  if (override.metaTitle?.trim()) {
    next.title = { absolute: override.metaTitle.trim() };
  }
  if (override.metaDescription?.trim()) {
    next.description = override.metaDescription.trim();
  }
  if (override.canonicalUrl?.trim()) {
    next.alternates = {
      ...(base.alternates ?? {}),
      canonical: override.canonicalUrl.trim(),
    };
  }
  if (override.robots?.trim()) {
    const raw = override.robots.toLowerCase();
    next.robots = {
      index: !raw.includes('noindex') && !raw.includes('none'),
      follow: !raw.includes('nofollow') && !raw.includes('none'),
    };
  }

  const ogTitle = override.ogTitle?.trim() || override.metaTitle?.trim();
  const ogDescription = override.ogDescription?.trim() || override.metaDescription?.trim();
  const ogImage = override.ogImage?.trim();
  if (ogTitle || ogDescription || ogImage) {
    next.openGraph = {
      ...(base.openGraph ?? {}),
      ...(ogTitle ? { title: ogTitle } : {}),
      ...(ogDescription ? { description: ogDescription } : {}),
      ...(ogImage ? { images: [{ url: ogImage, alt: ogTitle || '' }] } : {}),
    };
    next.twitter = {
      ...(base.twitter ?? {}),
      ...(ogTitle ? { title: ogTitle } : {}),
      ...(ogDescription ? { description: ogDescription } : {}),
      ...(ogImage ? { images: [ogImage] } : {}),
    };
  }

  return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isValidAggregateRating(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const rating = Number(value.ratingValue);
  const count = Number(value.reviewCount ?? value.ratingCount);
  return Number.isFinite(rating) && rating > 0 && Number.isFinite(count) && count > 0;
}

function isValidReview(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0 && value.every((item) => isRecord(item));
  return isRecord(value) && (Boolean(value.reviewBody) || Boolean(value.author) || Boolean(value.reviewRating));
}

function extractReviews(node: unknown): { aggregateRating?: unknown; review?: unknown } {
  let aggregateRating: unknown;
  let review: unknown;
  const walk = (cur: unknown) => {
    if (!cur || typeof cur !== 'object') return;
    if (Array.isArray(cur)) {
      cur.forEach(walk);
      return;
    }
    const rec = cur as Record<string, unknown>;
    if (!aggregateRating && isValidAggregateRating(rec.aggregateRating)) aggregateRating = rec.aggregateRating;
    if (!review && isValidReview(rec.review)) review = rec.review;
    if (Array.isArray(rec['@graph'])) walk(rec['@graph']);
  };
  walk(node);
  return {
    ...(aggregateRating !== undefined ? { aggregateRating } : {}),
    ...(review !== undefined ? { review } : {}),
  };
}

/**
 * Replaces page JSON-LD with the plugin's structuredData override while strictly
 * preserving any valid aggregateRating / review already present on the base Product node.
 */
export function mergeJsonLdPreservingReviews(
  baseJsonLdString: string,
  overrideStructuredData: unknown,
): string {
  if (!overrideStructuredData || typeof overrideStructuredData !== 'object') {
    return baseJsonLdString;
  }
  let baseParsed: unknown = null;
  try {
    baseParsed = JSON.parse(baseJsonLdString);
  } catch {
    baseParsed = null;
  }
  const cloned = JSON.parse(JSON.stringify(overrideStructuredData)) as Record<string, unknown>;
  const reviews = extractReviews(baseParsed);

  const attach = (node: Record<string, unknown>): boolean => {
    const t = node['@type'];
    const isProduct = t === 'Product' || (Array.isArray(t) && t.includes('Product'));
    if (!isProduct) return false;
    if (reviews.aggregateRating !== undefined && !isValidAggregateRating(node.aggregateRating)) {
      node.aggregateRating = reviews.aggregateRating;
    }
    if (reviews.review !== undefined && !isValidReview(node.review)) {
      node.review = reviews.review;
    }
    return true;
  };

  if (!attach(cloned) && Array.isArray(cloned['@graph'])) {
    for (const item of cloned['@graph']) {
      if (isRecord(item) && attach(item)) break;
    }
  }
  return JSON.stringify(cloned).replace(/</g, '\\u003c');
}

/**
 * Client-side fire-and-forget 404 hit reporter so broken URLs automatically feed
 * the SEO Manager's 404 → 301 Closure workbench.
 */
export function reportStorefrontNotFound(pathname: string | null | undefined): void {
  if (!pathname || !pathname.startsWith('/') || pathname.length > 1024) return;
  if (pathname.startsWith('/_next/') || pathname.startsWith('/api/')) return;
  const lastSegment = pathname.slice(pathname.lastIndexOf('/') + 1);
  if (/\.[a-z0-9]{2,6}$/i.test(lastSegment)) return;

  const payload = JSON.stringify({ path: pathname });
  const send = async () => {
    try {
      const first = await fetch('/api/v1/plugins/seo/store/redirects/track-404', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
        keepalive: true,
      });
      if (first.ok) return;
    } catch {
      // try fallback below
    }
    try {
      await fetch('/api/v1/extensions/plugin/seo/api/store/redirects/track-404', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: payload,
        keepalive: true,
      });
    } catch {
      // Telemetry must never interrupt the 404 view.
    }
  };
  void send();
}
