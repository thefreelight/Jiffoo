/**
 * Data-fed detail pages of the active theme
 * (theme.json → `x-jiffoo-seo.dynamicPages`).
 *
 * A theme that renders thousands of detail pages from its own feed — a game
 * catalog, say — declares where the feed lives. The host reads it for the
 * sitemap and for each page's title and description, so neither needs
 * per-page code. Feeds are fetched server-side and kept per isolate for ten
 * minutes, or for as long as the feed's own `Cache-Control` says; a feed that
 * cannot be read contributes no items and never fails the page that asked
 * for it.
 */
import type { ThemeDynamicPage } from 'shared/src/types/theme';
import { getDeclaredThemeDynamicPages } from '@/lib/themes/theme-seo';
import { gateCookieHeader } from '@/lib/cloudflare/gate-cookie';

const FEED_TTL_MS = 10 * 60 * 1000;
/** A feed that failed to load is not asked again at once: every page would retry it. */
const FEED_RETRY_MS = 60 * 1000;
const FEED_TIMEOUT_MS = 8_000;
/** Same ceiling as the product surface, so one theme cannot make the sitemap unbounded. */
const MAX_ITEMS_PER_PAGE = 5000;
/** A feed may ask to be kept for less time than the default, but not for longer, and never for less than this. */
const FEED_MIN_TTL_MS = 1_000;

type Item = Record<string, unknown>;

interface FeedEntry {
  document: unknown;
  fetchedAt: number;
  /** How long this read stays fresh; each read carries its own, read from the feed's `Cache-Control`. */
  ttl: number;
}

const feeds = new Map<string, FeedEntry>();
const inflight = new Map<string, Promise<void>>();

/**
 * How long a feed says a read may be kept: the `max-age` of its `Cache-Control`,
 * within the default's bounds. A feed that names no `max-age` and no directive
 * against caching keeps the default, as a packaged file does. A feed that forbids
 * caching — `no-store`, `max-age=0` — is still kept for the minimum: without that,
 * every page would read it.
 */
export function feedTtlMs(cacheControl: string | null | undefined): number {
  if (!cacheControl) return FEED_TTL_MS;
  const maxAge = /\bmax-age\s*=\s*"?(\d+)"?/i.exec(cacheControl);
  // A feed that forbids caching (`no-store`, `max-age=0`) is kept for the minimum all the same.
  if (!maxAge) return /\bno-store\b/i.test(cacheControl) ? FEED_MIN_TTL_MS : FEED_TTL_MS;
  const seconds = Number(maxAge[1]);
  return Math.min(FEED_TTL_MS, Math.max(FEED_MIN_TTL_MS, seconds * 1000));
}

/** The theme whose pages apply on this deployment: the active theme, else the pinned or fallback slug. */
export function dynamicPagesThemeSlug(activeThemeSlug?: string | null): string | undefined {
  const slug = activeThemeSlug || process.env.THEME_SLUG_PIN || process.env.NEXT_PUBLIC_FALLBACK_THEME_SLUG;
  return slug?.trim() || undefined;
}

/** The detail pages the active theme declares; empty when it declares none. */
export function declaredDynamicPages(activeThemeSlug?: string | null): readonly ThemeDynamicPage[] {
  const slug = dynamicPagesThemeSlug(activeThemeSlug);
  return slug ? getDeclaredThemeDynamicPages(slug) : [];
}

function readItems(document: unknown, itemsPath?: string): Item[] {
  let node: unknown = document;
  for (const key of itemsPath ? itemsPath.split('.') : []) {
    node = node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined;
  }
  return Array.isArray(node)
    ? node.filter((entry): entry is Item => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
    : [];
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Where a feed is read from: a source that is a path on this storefront is resolved against its origin. */
export function feedUrl(source: string, origin: string): string {
  return new URL(source, origin).toString();
}

async function refreshFeed(url: string): Promise<void> {
  const previous = feeds.get(url);
  try {
    // A feed on this storefront's own address meets its passphrase gate like anyone else; the read carries the gate's cookie.
    const response = await fetch(url, { signal: AbortSignal.timeout(FEED_TIMEOUT_MS), headers: { accept: 'application/json', ...(await gateCookieHeader()) } });
    if (!response.ok) throw new Error(`feed ${url} answered ${response.status}`);
    const document: unknown = await response.json();
    feeds.set(url, { document, fetchedAt: Date.now(), ttl: feedTtlMs(response.headers.get('cache-control')) });
  } catch {
    // Keep serving what was read before, if any, and count the failure as a load
    // that stays fresh for a minute — so the feed is neither hammered nor
    // retried on every page until it answers again. The minute is counted against
    // the ttl the feed last carried: a feed kept for thirty seconds must not, by
    // failing once, be left stale for ten minutes.
    feeds.set(url, { document: previous?.document, fetchedAt: Date.now() - (previous?.ttl ?? FEED_TTL_MS) + FEED_RETRY_MS, ttl: previous?.ttl ?? FEED_TTL_MS });
  }
}

async function loadFeed(source: string, origin: string): Promise<unknown> {
  const url = feedUrl(source, origin);
  const cached = feeds.get(url);
  if (cached && Date.now() - cached.fetchedAt < cached.ttl) return cached.document;
  let pending = inflight.get(url);
  if (!pending) {
    pending = refreshFeed(url).finally(() => inflight.delete(url));
    inflight.set(url, pending);
  }
  await pending;
  return feeds.get(url)?.document;
}

/** The items of one declared page, every source merged; empty when no source can be read. */
export async function loadDynamicPageItems(page: ThemeDynamicPage, origin: string): Promise<Item[]> {
  const documents = await Promise.all(page.sources.map((source) => loadFeed(source, origin)));
  return documents.flatMap((document) => readItems(document, page.items)).slice(0, MAX_ITEMS_PER_PAGE);
}

/**
 * Whether the page's feeds know an item by its id. True when a feed that was
 * read holds it. False when every feed was read, named items, and none holds
 * it. Null otherwise — an unread feed says nothing about the item, and a feed
 * whose document yields no item is more likely a declaration that misses the
 * document than a catalogue that emptied, so neither may be read as "not
 * found": a caller that answers not-found on false must not on null.
 */
export async function dynamicPageKnowsItem(page: ThemeDynamicPage, id: string, origin: string): Promise<boolean | null> {
  const documents = await Promise.all(page.sources.map((source) => loadFeed(source, origin)));
  const read = documents.flatMap((document) => (document === undefined ? [] : readItems(document, page.items)));
  const wanted = id.trim();
  if (wanted && read.some((item) => dynamicPageItemId(page, item) === wanted && dynamicPagePath(page, item) !== null)) return true;
  if (documents.some((document) => document === undefined) || read.length === 0) return null;
  return false;
}

/**
 * The path of one item's page. Each `:name` segment of the declared path is
 * filled from the item field of that name; an item that lacks a value for any
 * of them has no page.
 */
export function dynamicPagePath(page: ThemeDynamicPage, item: Item): string | null {
  let complete = true;
  const segments = page.path.split('/').map((segment) => {
    if (!segment.startsWith(':')) return segment;
    const value = item[segment.slice(1)];
    if (typeof value !== 'string' && typeof value !== 'number' || String(value) === '') complete = false;
    return encodeURIComponent(String(value));
  });
  return complete ? segments.join('/') : null;
}

/** The value that identifies an item in URLs, or null when the item has none. */
export function dynamicPageItemId(page: ThemeDynamicPage, item: Item): string | null {
  const value = item[page.idField];
  return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
}

/** Title and description of one item's page, from the fields the theme names (defaulting to `title` and `description`). */
export function dynamicPageCopy(page: ThemeDynamicPage, item: Item): { title?: string; description?: string } {
  return {
    title: text(item[page.titleField ?? 'title']),
    description: text(item[page.descriptionField ?? 'description']),
  };
}
