/**
 * Search indexing of this storefront deployment.
 *
 * A preview deployment sets `SHOP_NOINDEX=1`: robots.txt disallows everything,
 * the sitemap is empty, and every page carries `noindex, nofollow` — so a
 * staging copy never competes with the public site in search results.
 */
import type { Metadata } from 'next';

export function storefrontIsNoindex(): boolean {
  return process.env.SHOP_NOINDEX === '1';
}

export const NOINDEX_DIRECTIVE = { index: false, follow: false } as const;

/**
 * A private or utility route (cart, account, search results, an order
 * receipt): robots.txt already keeps crawlers away from most of them, but a
 * page that cannot be crawled cannot say "noindex" either, so the directive is
 * on the page as well — for the day the disallow list changes, and for the
 * routes it does not cover. Links on the page stay followable.
 */
export const PRIVATE_PAGE_METADATA: Metadata = { robots: { index: false, follow: true } };
