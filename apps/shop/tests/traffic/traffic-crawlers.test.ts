import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/server-api-url', () => ({ resolveServerApiOrigin: vi.fn(async () => 'https://api.bokmoo.example') }));

import { buildCrawlReport, isPageRequest, mayBeCrawler, reportCrawlerPageRequest } from '@/lib/traffic-crawlers';
import { isTrafficCollectionEnabled, resetTrafficSwitchCache, trafficSwitch } from '@/lib/traffic-server';

// The storefront's own server tells the Core API about page requests that did
// not come from a browser. Which of them are worth a row is the Core API's
// decision; here a request is only recognised as "not a browser", and nothing
// a request waits on ever depends on the report.
const CHROME =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const GPTBOT =
  'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)';
const ORIGIN = 'https://www.bokmoo.com';

const page = (overrides: Partial<Parameters<typeof reportCrawlerPageRequest>[0]> = {}) => ({
  method: 'GET',
  url: new URL(`${ORIGIN}/en/products/japan?utm_source=x`),
  userAgent: GPTBOT,
  rsc: null,
  ...overrides,
});

describe('mayBeCrawler', () => {
  it('knows a request that did not come from a browser', () => {
    const others = [
      GPTBOT,
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 (compatible; Google-Extended/1.0)',
      'Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/html.html)',
      'meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)',
      'Mozilla/5.0 (compatible; Claude-Web/1.0; +@AnthropicAI)',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1 DuckDuckGo/7.172.1 FBIS/2.1 WebKit/17621.2.10.10.12 Mobile/15E148 Bot/1.0',
      'facebookexternalhit/1.1',
      'curl/8.4.0',
    ];
    for (const userAgent of others) expect(mayBeCrawler(userAgent), userAgent.slice(0, 60)).toBe(true);
  });

  it('never reports a browser, including the browsers inside apps', () => {
    const browsers = [
      CHROME,
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:127.0) Gecko/20100101 Firefox/127.0',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.44(0x18002c2f) NetType/WIFI Language/zh_CN',
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 WhatsApp/2.23.24.14',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FB4a;FBAV445.0.0.32.118;]',
      'Mozilla/5.0 (Windows NT 6.1; Trident/7.0; rv:11.0) like Gecko',
    ];
    for (const userAgent of browsers) expect(mayBeCrawler(userAgent), userAgent.slice(0, 60)).toBe(false);
  });

  it('reports nothing when there is no user agent to go by', () => {
    expect(mayBeCrawler('')).toBe(false);
    expect(mayBeCrawler('   ')).toBe(false);
  });
});

describe('isPageRequest', () => {
  it('is a document request a browser would show', () => {
    for (const path of ['/', '/en', '/en/products/japan', '/zh-Hans/products/japan-1gb-7d', '/sitemap']) {
      expect(isPageRequest({ method: 'GET', pathname: path, rsc: null }), path).toBe(true);
      expect(isPageRequest({ method: 'HEAD', pathname: path, rsc: null }), path).toBe(true);
    }
  });

  it('is not a file, data, the Core API, or another method', () => {
    const notPages = [
      { method: 'POST', pathname: '/en/products/japan', rsc: null },
      { method: 'GET', pathname: '/en/products/japan', rsc: '1' },
      { method: 'GET', pathname: '/api/v1/products', rsc: null },
      { method: 'GET', pathname: '/_next/static/chunks/main.js', rsc: null },
      { method: 'GET', pathname: '/_next/image?url=%2Fphoto.jpg', rsc: null },
      { method: 'GET', pathname: '/plugins/support-hub/file.js', rsc: null },
      { method: 'GET', pathname: '/uploads/logo.png', rsc: null },
      { method: 'GET', pathname: '/media/catalog/1/photo.jpg', rsc: null },
      { method: 'GET', pathname: '/robots.txt', rsc: null },
      { method: 'GET', pathname: '/sitemap.xml', rsc: null },
      { method: 'GET', pathname: '/en/og-image.png', rsc: null },
    ];
    for (const request of notPages) expect(isPageRequest(request), `${request.method} ${request.pathname}`).toBe(false);
  });
});

describe('buildCrawlReport', () => {
  it('says which page, on which storefront, was asked for by which client — and nothing else', () => {
    expect(buildCrawlReport({ hostname: 'www.bokmoo.com', pathname: '/en/products/japan', search: '?utm_source=x', userAgent: `  ${GPTBOT}  ` }))
      .toEqual({ v: 1, h: 'www.bokmoo.com', p: '/en/products/japan?utm_source=x', ua: GPTBOT });
  });

  it('cuts a user agent that is too long to be one', () => {
    const report = buildCrawlReport({ hostname: 'www.bokmoo.com', pathname: '/en', search: '', userAgent: 'x'.repeat(900) });
    expect((report.ua as string).length).toBe(512);
  });
});

describe('reportCrawlerPageRequest', () => {
  let clock: number;
  const switchOn = () =>
    vi.fn(async () => new Response(JSON.stringify({ success: true, data: { enabled: true } }), { status: 200 }));
  const callsTo = (path: string) =>
    (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).endsWith(path));
  const sent = () => callsTo('/api/v1/traffic/crawl');
  const asked = () => callsTo('/api/v1/traffic/config').length;

  beforeEach(() => {
    resetTrafficSwitchCache();
    clock = Date.UTC(2026, 10, 28, 4);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('reports the page, the storefront and the client once the switch is known to be on', async () => {
    vi.stubGlobal('fetch', switchOn());
    await isTrafficCollectionEnabled({ apiOrigin: ORIGIN, now: () => clock });

    reportCrawlerPageRequest(page(), () => clock);

    const reports = sent();
    expect(reports).toHaveLength(1);
    const [url, init] = reports[0] as unknown as [string, RequestInit];
    expect(url).toBe(`${ORIGIN}/api/v1/traffic/crawl`);
    expect(init.method).toBe('POST');
    expect(init.cache).toBe('no-store');
    expect(init.credentials).toBe('omit');
    // No browser origin on a server's own request: the storefront names itself
    // the way a proxy names it when it forwards a page view.
    expect(init.headers).toEqual({ 'content-type': 'text/plain', 'x-forwarded-host': 'www.bokmoo.com' });
    expect(JSON.parse(String(init.body))).toEqual({ v: 1, h: 'www.bokmoo.com', p: '/en/products/japan?utm_source=x', ua: GPTBOT });
  });

  it('reports nothing for a browser, for something that is not a page, or while the switch is off', async () => {
    vi.stubGlobal('fetch', switchOn());
    await isTrafficCollectionEnabled({ apiOrigin: ORIGIN, now: () => clock });
    reportCrawlerPageRequest(page({ userAgent: CHROME }), () => clock);
    reportCrawlerPageRequest(page({ userAgent: '' }), () => clock);
    reportCrawlerPageRequest(page({ method: 'POST' }), () => clock);
    reportCrawlerPageRequest(page({ url: new URL(`${ORIGIN}/_next/static/chunks/main.js`) }), () => clock);
    reportCrawlerPageRequest(page({ rsc: '1' }), () => clock);
    expect(sent()).toHaveLength(0);

    resetTrafficSwitchCache();
    const off = vi.fn(async () => new Response(JSON.stringify({ success: true, data: { enabled: false } }), { status: 200 }));
    vi.stubGlobal('fetch', off);
    await isTrafficCollectionEnabled({ apiOrigin: ORIGIN, now: () => clock });
    reportCrawlerPageRequest(page(), () => clock);
    reportCrawlerPageRequest(page(), () => clock);
    // Asked about the switch once; nothing was reported.
    expect(off).toHaveBeenCalledTimes(1);
  });

  it('asks about the switch in the background when it is not known yet, and reports nothing until then', async () => {
    const fetchMock = switchOn();
    vi.stubGlobal('fetch', fetchMock);
    reportCrawlerPageRequest(page(), () => clock);
    reportCrawlerPageRequest(page(), () => clock);
    // Both requests ask; neither is reported.
    expect(sent()).toHaveLength(0);
    expect(asked()).toBe(2);
    expect(String((fetchMock.mock.calls[0] as unknown as [string])[0])).toBe(`${ORIGIN}/api/v1/traffic/config`);

    // The answer arrives: the next request is reported.
    await vi.waitFor(() => expect(trafficSwitch(() => clock)).toEqual({ enabled: true }));
    reportCrawlerPageRequest(page(), () => clock);
    expect(sent()).toHaveLength(1);

    // Once the window has passed the switch is asked again, and nothing is
    // reported on a stale answer.
    const asksSoFar = asked();
    clock += 31_000;
    reportCrawlerPageRequest(page(), () => clock);
    expect(sent()).toHaveLength(1);
    expect(asked()).toBe(asksSoFar + 1);
  });

  it('never fails the request when the report cannot be sent', async () => {
    vi.stubGlobal('fetch', switchOn());
    await isTrafficCollectionEnabled({ apiOrigin: ORIGIN, now: () => clock });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('connection refused'); }));
    expect(() => reportCrawlerPageRequest(page(), () => clock)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});
