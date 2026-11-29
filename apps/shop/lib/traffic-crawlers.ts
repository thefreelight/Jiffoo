import { isTrafficCollectionEnabled, trafficSwitch } from '@/lib/traffic-server';

const CRAWL_PATH = '/api/v1/traffic/crawl';
const USER_AGENT_MAX_LENGTH = 512;

// Paths that are not pages: what the Core API serves, the framework's own
// files, a client-side navigation's data, media.
const NOT_A_PAGE = ['/api/', '/_next/', '/plugins/', '/extensions/', '/uploads/', '/media/', '/theme-app/'];
const LAST_SEGMENT = /\.([a-z0-9]{2,5})$/i;

// A word that names a crawler: bot / spider / crawler / scraper as the end of
// a word (Googlebot, GPTBot, Baiduspider), and the ones named without any of
// them. This is not a list of crawlers worth a log — the Core API holds that
// one — only a cheap first cut, so that browsers are never reported.
const CRAWLER_WORD = /[a-z]*(?:bot|spider|crawler|scraper)\b|externalagent|externalfetcher|slurp|headless\w*/i;
// Every browser says which engine renders the page for it.
const BROWSER_ENGINE = /applewebkit|gecko|trident|presto/i;

/**
 * Whether a request may have come from something other than a browser. A
 * browser's user agent names the engine that renders the page; a crawler
 * either names itself or names no engine at all. What a crawler with a
 * browser's own user agent cannot be told apart, here or anywhere.
 */
export function mayBeCrawler(userAgent: string): boolean {
  const value = userAgent.trim();
  // Nothing to go by leaves nothing for the Core API to match a rule against.
  if (value === '') return false;
  if (CRAWLER_WORD.test(value)) return true;
  return !(/^mozilla\/5\.0/i.test(value) && BROWSER_ENGINE.test(value));
}

/** A request for a page: a document a browser would show, not a file, data or the Core API. */
export function isPageRequest(request: { method: string; pathname: string; rsc: string | null }): boolean {
  if (request.method !== 'GET' && request.method !== 'HEAD') return false;
  if (NOT_A_PAGE.some((prefix) => request.pathname.startsWith(prefix))) return false;
  // The data of a client-side navigation.
  if (request.rsc === '1') return false;
  return !LAST_SEGMENT.test(request.pathname.slice(request.pathname.lastIndexOf('/') + 1));
}

/** What the storefront's own server tells the Core API about one page request. */
export function buildCrawlReport(input: { hostname: string; pathname: string; search: string; userAgent: string }): Record<string, unknown> {
  return {
    v: 1,
    h: input.hostname,
    p: `${input.pathname}${input.search}`,
    ua: input.userAgent.trim().slice(0, USER_AGENT_MAX_LENGTH),
  };
}

export interface CrawlerReportRequest {
  method: string;
  /** The request's address as the storefront sees it: origin, hostname, pathname and search. */
  url: URL;
  userAgent: string;
  rsc: string | null;
}

/**
 * Tells the Core API about a page request that did not come from a browser.
 * Which requests are worth a row is the Core API's decision (a rule list), so
 * everything that is not a browser is reported and nothing here knows a
 * crawler by name. Page views are only counted while the traffic switch is on,
 * and reports are only sent then; the switch is read from the Core API in the
 * background and never looked up for a request that is waiting. Nothing here
 * is awaited by the request, and nothing here can fail it.
 */
export function reportCrawlerPageRequest(request: CrawlerReportRequest, now: () => number = Date.now): void {
  if (!isPageRequest({ method: request.method, pathname: request.url.pathname, rsc: request.rsc })) return;
  const state = trafficSwitch(now);
  if (state?.enabled === false) return;
  if (!mayBeCrawler(request.userAgent)) return;

  const origin = request.url.origin;
  if (state === null) {
    void isTrafficCollectionEnabled({ apiOrigin: origin, now }).catch(() => undefined);
    return;
  }
  void fetch(`${origin}${CRAWL_PATH}`, {
    method: 'POST',
    // The request carries no browser origin; the storefront names itself the
    // way a storefront proxy names it when it forwards a page view.
    headers: { 'content-type': 'text/plain', 'x-forwarded-host': request.url.hostname },
    body: JSON.stringify(buildCrawlReport({
      hostname: request.url.hostname,
      pathname: request.url.pathname,
      search: request.url.search,
      userAgent: request.userAgent,
    })),
    cache: 'no-store',
    credentials: 'omit',
  }).catch(() => undefined);
}
