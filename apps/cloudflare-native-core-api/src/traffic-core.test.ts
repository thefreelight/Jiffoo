import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Traffic collection core (pure half): what a beacon keeps, how hosts match
// rules, which channel a visit belongs to, machine and device detection, day
// ranges, the per-month visitor key, and the mirror guard that keeps the
// native and Node copies identical.
import {
  EMPTY_TRAFFIC_RULES,
  TRAFFIC_CHANNELS,
  classifyTraffic,
  looksLikeTrafficBot,
  normalizeTrafficHost,
  normalizeTrafficReferrer,
  ownAffiliateCode,
  parseTrafficPageview,
  parseTrafficPeriod,
  parseTrafficRules,
  trafficClientCountry,
  trafficClientIp,
  trafficCrawlerToken,
  trafficDayKey,
  trafficDevice,
  trafficHostMatches,
  trafficOriginHost,
  trafficVisitorKey,
  type TrafficAcquisition,
  TRAFFIC_CLICK_PARAMS,
  type TrafficChannel,
  type TrafficChannelRules,
  DEFAULT_TRAFFIC_RULES,
} from '../../../packages/shared/src/domain/traffic';

const OWN_HOST = 'www.bokmoo.com';

const acquisition = (overrides: Partial<TrafficAcquisition> = {}): TrafficAcquisition => ({
  referrerHost: null,
  utmSource: null,
  utmMedium: null,
  utmCampaign: null,
  clickIds: [],
  ...overrides,
});

const RULES_DOCUMENT = {
  version: 1,
  ai: ['ChatGPT.com', 'chatgpt', 'perplexity.ai'],
  search: ['google.*', 'baidu.com', 'bing.com'],
  searchExclude: ['mail.google.*'],
  social: ['facebook.com', 'x.com'],
  email: ['mail.google.*'],
  paidMediums: ['cpc', 'Paid_Search'],
  paidClickParams: ['gclid', 'msclkid'],
  emailMediums: ['email'],
  socialMediums: ['social', 'social-media'],
};

const rules = (): TrafficChannelRules => {
  const parsed = parseTrafficRules(RULES_DOCUMENT);
  if (parsed === null) throw new Error('fixture rules must parse');
  return parsed;
};

describe('normalizeTrafficHost', () => {
  it('lowercases and drops a trailing root dot', () => {
    expect(normalizeTrafficHost('WWW.Bokmoo.com.')).toBe('www.bokmoo.com');
    expect(normalizeTrafficHost('esim.bokmoo.com')).toBe('esim.bokmoo.com');
  });

  it('rejects anything that is not a plain hostname', () => {
    expect(normalizeTrafficHost('https://www.bokmoo.com')).toBeNull();
    expect(normalizeTrafficHost('www bokmoo.com')).toBeNull();
    expect(normalizeTrafficHost('www_bokmoo.com')).toBeNull();
    expect(normalizeTrafficHost('-bokmoo.com')).toBeNull();
    expect(normalizeTrafficHost('a'.repeat(254))).toBeNull();
    expect(normalizeTrafficHost(42)).toBeNull();
    expect(normalizeTrafficHost(null)).toBeNull();
  });
});

describe('normalizeTrafficReferrer', () => {
  it('keeps only the hostname of an http(s) referrer', () => {
    expect(normalizeTrafficReferrer('https://www.google.com/search?q=esim#top', OWN_HOST)).toBe('google.com');
    expect(normalizeTrafficReferrer('http://www.perplexity.ai/search/abc?utm_source=x', OWN_HOST)).toBe('perplexity.ai');
    expect(normalizeTrafficReferrer('https://chatgpt.com/c/1a2b', OWN_HOST)).toBe('chatgpt.com');
  });

  it('does not treat the site itself as a source', () => {
    expect(normalizeTrafficReferrer('https://www.bokmoo.com/en/cart', OWN_HOST)).toBeNull();
    expect(normalizeTrafficReferrer('https://bokmoo.com/en', OWN_HOST)).toBeNull();
    // A sibling storefront host on the same site is still the site itself.
    expect(normalizeTrafficReferrer('https://esim.bokmoo.com/plans', OWN_HOST)).toBeNull();
    expect(normalizeTrafficReferrer('https://www.notbokmoo.com/x', OWN_HOST)).toBe('notbokmoo.com');
  });

  it('keeps the site a link in an Android app points at', () => {
    expect(
      normalizeTrafficReferrer('android-app://com.google.android.googlequicksearchbox/https/www.google.com', OWN_HOST),
    ).toBe('google.com');
    expect(normalizeTrafficReferrer('android-app://com.google.android.gm/https/mail.google.com', OWN_HOST)).toBe('mail.google.com');
    expect(normalizeTrafficReferrer('android-app://com.example.app', OWN_HOST)).toBeNull();
  });

  it('drops referrers it cannot read or that are not web pages', () => {
    expect(normalizeTrafficReferrer('', OWN_HOST)).toBeNull();
    expect(normalizeTrafficReferrer('android-app://com.google.android.gm', OWN_HOST)).toBeNull();
    expect(normalizeTrafficReferrer('javascript:alert(1)', OWN_HOST)).toBeNull();
    expect(normalizeTrafficReferrer('about:blank', OWN_HOST)).toBeNull();
    expect(normalizeTrafficReferrer('not a url', OWN_HOST)).toBeNull();
    expect(normalizeTrafficReferrer(null, OWN_HOST)).toBeNull();
  });
});

describe('trafficHostMatches', () => {
  it('matches a host and its subdomains', () => {
    expect(trafficHostMatches('facebook.com', ['facebook.com'])).toBe(true);
    expect(trafficHostMatches('m.facebook.com', ['facebook.com'])).toBe(true);
    expect(trafficHostMatches('facebook.com.evil.io', ['facebook.com'])).toBe(false);
    expect(trafficHostMatches('notfacebook.com', ['facebook.com'])).toBe(false);
  });

  it('matches a top-level-domain family but not look-alikes', () => {
    expect(trafficHostMatches('google.com', ['google.*'])).toBe(true);
    expect(trafficHostMatches('www.google.co.uk', ['google.*'])).toBe(true);
    expect(trafficHostMatches('images.google.de', ['google.*'])).toBe(true);
    expect(trafficHostMatches('googleusercontent.com', ['google.*'])).toBe(false);
    expect(trafficHostMatches('notgoogle.com', ['google.*'])).toBe(false);
    expect(trafficHostMatches('google.complex.io', ['google.*'])).toBe(false);
  });

  it('compares bare tokens exactly', () => {
    expect(trafficHostMatches('chatgpt', ['chatgpt', 'claude'])).toBe(true);
    expect(trafficHostMatches('xchatgpt', ['chatgpt'])).toBe(false);
    expect(trafficHostMatches('chatgpt.com', ['chatgpt'])).toBe(false);
    expect(trafficHostMatches('anything', [])).toBe(false);
  });
});

describe('parseTrafficRules', () => {
  it('accepts a well-formed document and normalises every entry', () => {
    expect(rules()).toEqual({
      version: 1,
      ai: ['chatgpt.com', 'chatgpt', 'perplexity.ai'],
      search: ['google.*', 'baidu.com', 'bing.com'],
      searchExclude: ['mail.google.*'],
      social: ['facebook.com', 'x.com'],
      email: ['mail.google.*'],
      paidMediums: ['cpc', 'paid_search'],
      paidClickParams: ['gclid', 'msclkid'],
      emailMediums: ['email'],
      socialMediums: ['social', 'social-media'],
      affiliate: [],
      affiliateMediums: [],
      affiliateClickParams: [],
      crawlerBots: [],
    });
  });

  it('reads the affiliate lists when the document has them', () => {
    const parsed = parseTrafficRules({
      ...RULES_DOCUMENT,
      affiliate: ['ShareASale.com', 'cj'],
      affiliateMediums: ['Affiliate'],
      affiliateClickParams: ['CJEvent'],
    });
    expect(parsed).toMatchObject({ affiliate: ['shareasale.com', 'cj'], affiliateMediums: ['affiliate'], affiliateClickParams: ['cjevent'] });
    expect(parseTrafficRules({ ...RULES_DOCUMENT, affiliate: 'not a list' })).toBeNull();
  });

  it('reads the crawler list when the document has it, and names no crawler by default', () => {
    const parsed = parseTrafficRules({ ...RULES_DOCUMENT, crawlerBots: ['GPTBot', 'meta-externalagent', 'google-extended', 'GPTBot'] });
    expect(parsed?.crawlerBots).toEqual(['gptbot', 'meta-externalagent', 'google-extended']);
    expect(DEFAULT_TRAFFIC_RULES.crawlerBots).toEqual([]);
    expect(parseTrafficRules({ ...RULES_DOCUMENT, crawlerBots: 'gptbot' })).toBeNull();
    expect(parseTrafficRules({ ...RULES_DOCUMENT, crawlerBots: ['GPT Bot'] })).toBeNull();
  });

  it('removes duplicates inside a list', () => {
    expect(parseTrafficRules({ ...RULES_DOCUMENT, social: ['x.com', 'X.com', 'x.com'] })?.social).toEqual(['x.com']);
  });

  it('rejects documents that are not usable as rules', () => {
    const bad = (patch: Record<string, unknown>) => parseTrafficRules({ ...RULES_DOCUMENT, ...patch });
    expect(parseTrafficRules(null)).toBeNull();
    expect(parseTrafficRules('rules')).toBeNull();
    expect(bad({ version: 0 })).toBeNull();
    expect(bad({ version: '1' })).toBeNull();
    expect(bad({ version: 1.5 })).toBeNull();
    expect(bad({ ai: 'chatgpt' })).toBeNull();
    expect(bad({ ai: [1] })).toBeNull();
    expect(bad({ ai: ['not a host'] })).toBeNull();
    expect(bad({ ai: ['goo*gle'] })).toBeNull();
    expect(bad({ ai: ['google.**'] })).toBeNull();
    expect(bad({ ai: ['a'.repeat(81)] })).toBeNull();
    expect(bad({ ai: [''] })).toBeNull();
    expect(bad({ ai: new Array(601).fill('x.com') })).toBeNull();
    expect(bad({ ai: new Array(600).fill('a.com'), search: new Array(600).fill('b.com') })).not.toBeNull();
  });
});

describe('parseTrafficPageview', () => {
  it('keeps the fields of a landing pageview and drops everything else from its address', () => {
    expect(
      parseTrafficPageview(
        {
          h: 'WWW.Bokmoo.com',
          p: '/en/products/esim-japan?utm_source=Newsletter&utm_medium=Email&utm_campaign=BF-2026&utm_content=&utm_term=%20&fbclid=x&msclkid=2&gclid=1&not-a-known-param=1#reviews',
          r: 'https://www.google.com/search?q=esim',
          w: 390,
        },
        'fallback.example',
      ),
    ).toEqual({
      host: 'www.bokmoo.com',
      path: '/en/products/esim-japan',
      referrerHost: 'google.com',
      utmSource: 'newsletter',
      utmMedium: 'email',
      utmCampaign: 'BF-2026',
      utmContent: null,
      utmTerm: null,
      // In the tracker's fixed order, whatever order the address had.
      clickIds: 'gclid,msclkid,fbclid',
      viewportWidth: 390,
      zoneOffsetMinutes: null,
    });
  });

  it('reads the viewer’s zone offset when the tracker sends one', () => {
    expect(parseTrafficPageview({ p: '/', z: 480 }, OWN_HOST)?.zoneOffsetMinutes).toBe(480);
    expect(parseTrafficPageview({ p: '/', z: -300 }, OWN_HOST)?.zoneOffsetMinutes).toBe(-300);
    expect(parseTrafficPageview({ p: '/', z: 900 }, OWN_HOST)?.zoneOffsetMinutes).toBeNull();
    expect(parseTrafficPageview({ p: '/', z: '480' }, OWN_HOST)?.zoneOffsetMinutes).toBeNull();
  });

  it('uses the caller-supplied host when the beacon carries none', () => {
    const pageview = parseTrafficPageview({ p: '/' }, 'shop.example.com');
    expect(pageview?.host).toBe('shop.example.com');
    expect(parseTrafficPageview({ p: '/' }, 'not a host')).toBeNull();
  });

  it('rejects beacons without a usable path', () => {
    expect(parseTrafficPageview({ h: 'www.bokmoo.com' }, 'www.bokmoo.com')).toBeNull();
    expect(parseTrafficPageview({ p: 'en/products' }, 'www.bokmoo.com')).toBeNull();
    expect(parseTrafficPageview({ p: '//evil.example/x' }, 'www.bokmoo.com')).toBeNull();
    expect(parseTrafficPageview({ p: 'https://evil.example/' }, 'www.bokmoo.com')).toBeNull();
    expect(parseTrafficPageview({ p: '/a/b\u0000c' }, 'www.bokmoo.com')).toBeNull();
    expect(parseTrafficPageview({ p: '/' + 'a'.repeat(2048) }, 'www.bokmoo.com')).toBeNull();
    expect(parseTrafficPageview('pageview', 'www.bokmoo.com')).toBeNull();
    expect(parseTrafficPageview(null, 'www.bokmoo.com')).toBeNull();
  });

  it('ignores malformed optional fields instead of failing the pageview', () => {
    const beacon = parseTrafficPageview(
      { p: `/?utm_source=${'a'.repeat(201)}&utm_medium=%00&gclid`, w: '390', r: '   ' },
      'www.bokmoo.com',
    );
    expect(beacon).toMatchObject({ utmSource: null, utmMedium: null, clickIds: 'gclid', viewportWidth: null, referrerHost: null });
    expect(parseTrafficPageview({ p: '/', w: -5 }, 'www.bokmoo.com')?.viewportWidth).toBeNull();
  });
});

describe('classifyTraffic', () => {
  const cases: [string, TrafficAcquisition, TrafficChannel][] = [
    ['a paid click id wins over everything', acquisition({ referrerHost: 'chatgpt.com', clickIds: ['gclid'] }), 'paid'],
    ['a paid medium', acquisition({ utmSource: 'ad', utmMedium: 'cpc' }), 'paid'],
    ['an AI assistant referrer', acquisition({ referrerHost: 'chatgpt.com' }), 'ai'],
    ['an AI assistant named by utm_source', acquisition({ utmSource: 'chatgpt' }), 'ai'],
    ['an AI assistant named by a host-like utm_source', acquisition({ utmSource: 'www.perplexity.ai' }), 'ai'],
    ['AI beats a search referrer on the same visit', acquisition({ referrerHost: 'google.com', utmSource: 'perplexity.ai' }), 'ai'],
    ['a search engine referrer', acquisition({ referrerHost: 'www.google.co.uk' }), 'search'],
    ['a Chinese search engine referrer', acquisition({ referrerHost: 'm.baidu.com' }), 'search'],
    ['a search host on the exclude list is not search', acquisition({ referrerHost: 'mail.google.com' }), 'email'],
    ['an e-mail medium', acquisition({ utmSource: 'nov', utmMedium: 'email' }), 'email'],
    ['a social medium', acquisition({ utmSource: 'ig', utmMedium: 'social-media' }), 'social'],
    ['a social referrer', acquisition({ referrerHost: 'mobile.x.com' }), 'social'],
    ['tagged traffic that fits no list', acquisition({ utmSource: 'partner', utmMedium: 'referral' }), 'campaign'],
    ['a campaign name alone', acquisition({ utmCampaign: 'spring' }), 'campaign'],
    ['any other external site', acquisition({ referrerHost: 'news.example.org' }), 'referral'],
    ['no referrer and no tags', acquisition(), 'direct'],
  ];

  it.each(cases)('%s', (_name, input, expected) => {
    expect(classifyTraffic(input, rules())).toBe(expected);
  });

  it("counts a partner's link as its own channel, after paid and before everything else", () => {
    // The storefront's own referral link needs no list at all.
    expect(classifyTraffic(acquisition({ landingPath: '/en/r/BOKMOO10' }), rules())).toBe('affiliate');
    const networks = parseTrafficRules({
      ...RULES_DOCUMENT,
      affiliate: ['shareasale.com', 'cj'],
      affiliateMediums: ['affiliate'],
      affiliateClickParams: ['cjevent'],
    });
    if (networks === null) throw new Error('fixture rules must parse');
    expect(classifyTraffic(acquisition({ referrerHost: 'www.shareasale.com' }), networks)).toBe('affiliate');
    expect(classifyTraffic(acquisition({ utmSource: 'cj' }), networks)).toBe('affiliate');
    expect(classifyTraffic(acquisition({ utmMedium: 'affiliate' }), networks)).toBe('affiliate');
    // Click parameters are compared without regard to case: networks mix upper and lower case in theirs.
    expect(classifyTraffic(acquisition({ clickIds: ['CJEvent'] }), networks)).toBe('affiliate');
    expect(classifyTraffic(acquisition({ referrerHost: 'chatgpt.com', landingPath: '/zh-Hans/r/summer' }), networks)).toBe('affiliate');
    expect(classifyTraffic(acquisition({ clickIds: ['gclid'], landingPath: '/en/r/BOKMOO10' }), networks)).toBe('paid');
    // A medium that used to be filed under paid now reads as a partner's link.
    expect(classifyTraffic(acquisition({ utmMedium: 'affiliate' }), rules())).toBe('campaign');
  });

  it('knows no market lists on its own', () => {
    expect(classifyTraffic(acquisition({ referrerHost: 'chatgpt.com' }), EMPTY_TRAFFIC_RULES)).toBe('referral');
    expect(classifyTraffic(acquisition({ utmMedium: 'cpc' }), EMPTY_TRAFFIC_RULES)).toBe('campaign');
  });

  it('always answers with a declared channel', () => {
    for (const channel of TRAFFIC_CHANNELS) expect(TRAFFIC_CHANNELS).toContain(channel);
    expect(classifyTraffic(acquisition({ referrerHost: 'unknown.example', utmSource: 'x' }), rules())).toBe('campaign');
  });
});

describe('trafficCrawlerToken', () => {
  const GPTBOT =
    'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)';
  const chrome =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const list = ['gptbot', 'claudebot', 'meta-externalagent', 'google-extended', 'googlebot-news'];

  it('files a hit under the first listed token the user agent names as a whole word', () => {
    expect(trafficCrawlerToken(GPTBOT, list)).toBe('gptbot');
    expect(trafficCrawlerToken('Mozilla/5.0 (compatible; ClaudeBot/1.0; +claude.ai)', list)).toBe('claudebot');
    expect(trafficCrawlerToken('meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)', list)).toBe('meta-externalagent');
    expect(trafficCrawlerToken('Mozilla/5.0 (compatible; Google-Extended/1.0)', list)).toBe('google-extended');
    expect(trafficCrawlerToken('Mozilla/5.0 (compatible; Googlebot-News/1.0)', list)).toBe('googlebot-news');
    // The list decides when a user agent names more than one.
    expect(trafficCrawlerToken(`${GPTBOT} bingbot/2.0`, [...list, 'bingbot'])).toBe('gptbot');
    expect(trafficCrawlerToken(`${GPTBOT} bingbot/2.0`, ['bingbot', ...list])).toBe('bingbot');
  });

  it('files nothing under a token the user agent only contains inside a longer name', () => {
    expect(trafficCrawlerToken(GPTBOT, ['bot', 'ptbot', 'gpt'])).toBeNull();
    expect(trafficCrawlerToken('Mozilla/5.0 (compatible; Googlebot-News/1.0)', ['googlebot'])).toBeNull();
    expect(trafficCrawlerToken('facebookexternalhit/1.1', ['externalagent', 'externalhit'])).toBeNull();
    expect(trafficCrawlerToken(chrome, list)).toBeNull();
    expect(trafficCrawlerToken(GPTBOT, [])).toBeNull();
    expect(trafficCrawlerToken('', list)).toBeNull();
  });

  it('takes a token for what it is, not as a pattern', () => {
    expect(trafficCrawlerToken('Mozilla/5.0 (compatible; a.b/1.0)', ['a.b'])).toBe('a.b');
    expect(trafficCrawlerToken('Mozilla/5.0 (compatible; axb/1.0)', ['a.b'])).toBeNull();
  });
});

describe('looksLikeTrafficBot', () => {
  it('recognises crawlers, fetchers and tooling', () => {
    const machines = [
      'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
      'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); ChatGPT-User/1.0; +https://openai.com/bot',
      'Mozilla/5.0 (compatible; Baiduspider/2.0; +http://www.baidu.com/search/spider.html)',
      'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'Mozilla/5.0 (compatible; YandexBot/3.0; +http://yandex.com/bots)',
      'Mozilla/5.0 (compatible; SemrushBot/7~bl; +http://www.semrush.com/bot.html)',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1 DuckDuckGo/7.172.1 FBIS/2.1 WebKit/17621.2.10.10.12 Mobile/15E148 Bot/1.0',
      'facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/120.0.0.0 Safari/537.36',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; Google Page Speed Insights) Chrome/120.0.0.0 Safari/537.36',
      'curl/8.4.0',
      'Python-urllib/3.11',
      '',
      'x'.repeat(600),
    ];
    for (const agent of machines) expect(looksLikeTrafficBot(agent)).toBe(true);
  });

  it('keeps real people, including in-app browsers', () => {
    const people = [
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1',
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.44(0x18002c2f) NetType/WIFI Language/zh_CN',
      'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36 WhatsApp/2.23.24.14',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FB_IAB/FB4A;FBAV/445.0.0.32.118;]',
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
    ];
    for (const agent of people) expect(looksLikeTrafficBot(agent)).toBe(false);
  });
});

describe('trafficDevice', () => {
  const desktop = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const iPad = 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
  const androidTablet = 'Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

  it('lets the viewport decide when the tracker sent one', () => {
    expect(trafficDevice(desktop, 390)).toBe('mobile');
    expect(trafficDevice(desktop, 900)).toBe('tablet');
    expect(trafficDevice(desktop, 1440)).toBe('desktop');
  });

  it('falls back to the user agent', () => {
    expect(trafficDevice(iPad, null)).toBe('tablet');
    expect(trafficDevice(androidTablet, null)).toBe('tablet');
    expect(trafficDevice(iphone, null)).toBe('mobile');
    expect(trafficDevice(desktop, null)).toBe('desktop');
    expect(trafficDevice('curl/8.4.0', null)).toBe('other');
  });
});

describe('day keys and periods', () => {
  const BEIJING = 480;

  it('buckets by the viewer’s zone', () => {
    expect(trafficDayKey(Date.UTC(2026, 10, 27, 16, 0, 0), BEIJING)).toBe(20261128);
    expect(trafficDayKey(Date.UTC(2026, 10, 27, 15, 59, 59), BEIJING)).toBe(20261127);
    expect(trafficDayKey(Date.UTC(2026, 10, 27, 15, 59, 59), 0)).toBe(20261127);
  });

  it('converts whole days to a half-open millisecond range', () => {
    expect(parseTrafficPeriod('20261128', '20261128', BEIJING)).toEqual([
      Date.UTC(2026, 10, 27, 16),
      Date.UTC(2026, 10, 28, 16),
    ]);
    expect(parseTrafficPeriod('2026-11-28', '2026-11-30', 0)).toEqual([Date.UTC(2026, 10, 28), Date.UTC(2026, 11, 1)]);
    // A zone west of UTC: its 31 October starts five hours after the UTC day.
    expect(parseTrafficPeriod('20261031', '20261101', -300)).toEqual([
      Date.UTC(2026, 9, 31, 5),
      Date.UTC(2026, 10, 2, 5),
    ]);
  });

  it('refuses periods it cannot honour', () => {
    expect(parseTrafficPeriod('20260231', '20260301', 0)).toBeNull();
    expect(parseTrafficPeriod('20261128', '20261101', 0)).toBeNull();
    expect(parseTrafficPeriod('20250101', '20261231', 0)).toBeNull();
    expect(parseTrafficPeriod('abc', '20261101', 0)).toBeNull();
    expect(parseTrafficPeriod('2026-1-1', '2026-11-01', 0)).toBeNull();
    expect(parseTrafficPeriod(undefined, null, 0)).toBeNull();
  });
});

describe('trafficVisitorKey', () => {
  const secret = 'unit-test-secret';
  const january = Date.UTC(2026, 0, 15);
  const february = Date.UTC(2026, 1, 15);

  it('is stable for the same visitor within a month', async () => {
    const first = await trafficVisitorKey(secret, '203.0.113.7', 'Mozilla/5.0 (iPhone)', january);
    const second = await trafficVisitorKey(secret, '203.0.113.7', 'Mozilla/5.0 (iPhone)', january + 60_000);
    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9a-f]{32}$/);
  });

  it('changes with the month, the address, the agent and the secret', async () => {
    const base = await trafficVisitorKey(secret, '203.0.113.7', 'Mozilla/5.0 (iPhone)', january);
    expect(await trafficVisitorKey(secret, '203.0.113.7', 'Mozilla/5.0 (iPhone)', february)).not.toBe(base);
    expect(await trafficVisitorKey(secret, '203.0.113.8', 'Mozilla/5.0 (iPhone)', january)).not.toBe(base);
    expect(await trafficVisitorKey(secret, '203.0.113.7', 'Mozilla/5.0 (iPad)', january)).not.toBe(base);
    expect(await trafficVisitorKey('other-secret', '203.0.113.7', 'Mozilla/5.0 (iPhone)', january)).not.toBe(base);
  });

  it('never contains the address it was derived from', async () => {
    const key = await trafficVisitorKey(secret, '203.0.113.7', 'Mozilla/5.0', january);
    expect(key).not.toContain('203');
  });
});

describe('request headers', () => {
  const headers = (map: Record<string, string>) => (name: string) => map[name.toLowerCase()] ?? null;

  it('takes the address the storefront proxy saw first, then the edge header', () => {
    expect(trafficClientIp(headers({ 'x-jiffoo-client-ip': '203.0.113.9', 'cf-connecting-ip': '2a06:98c0:3600::103' }))).toBe('203.0.113.9');
    expect(trafficClientIp(headers({ 'cf-connecting-ip': '203.0.113.8' }))).toBe('203.0.113.8');
    expect(trafficClientIp(headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }))).toBe('203.0.113.7');
    expect(trafficClientIp(headers({}))).toBe('unknown');
  });

  it('reads a two-letter country code and nothing else', () => {
    expect(trafficClientCountry(headers({ 'x-jiffoo-client-country': 'cn', 'cf-ipcountry': 'US' }))).toBe('CN');
    expect(trafficClientCountry(headers({ 'cf-ipcountry': 'us' }))).toBe('US');
    expect(trafficClientCountry(headers({ 'cf-ipcountry': 'XX' }))).toBe('XX');
    expect(trafficClientCountry(headers({ 'cf-ipcountry': '1' }))).toBeNull();
    expect(trafficClientCountry(headers({}))).toBeNull();
  });

  it('accepts a beacon only from the storefront that sent it', () => {
    const SHOP = 'https://www.bokmoo.com';
    expect(trafficOriginHost(SHOP, null, 'same-origin')).toBe('www.bokmoo.com');
    expect(trafficOriginHost(SHOP, 'www.bokmoo.com', null)).toBe('www.bokmoo.com');
    expect(trafficOriginHost(SHOP, 'api.bokmoo.com', null)).toBeNull();
    expect(trafficOriginHost(SHOP, 'www.bokmoo.com', 'cross-site')).toBeNull();
    expect(trafficOriginHost(null, null, null)).toBeNull();
    expect(trafficOriginHost('', null, null)).toBeNull();
    expect(trafficOriginHost('chrome-extension://abc', null, null)).toBeNull();
    expect(trafficOriginHost('https://evil.example', null, null)).toBe('evil.example');
  });
});

describe('default channel rules', () => {
  it('are a valid rules document', () => {
    expect(parseTrafficRules(DEFAULT_TRAFFIC_RULES)).toEqual(DEFAULT_TRAFFIC_RULES);
  });

  it('sort the referrers merchants ask about into the right channel', () => {
    const of = (referrerHost: string): TrafficChannel => classifyTraffic(acquisition({ referrerHost }), DEFAULT_TRAFFIC_RULES);
    expect(of('chatgpt.com')).toBe('ai');
    expect(of('www.perplexity.ai')).toBe('ai');
    expect(of('gemini.google.com')).toBe('ai');
    expect(of('copilot.microsoft.com')).toBe('ai');
    expect(of('claude.ai')).toBe('ai');
    expect(of('www.doubao.com')).toBe('ai');
    expect(of('kimi.moonshot.cn')).toBe('ai');
    expect(of('yuanbao.tencent.com')).toBe('ai');
    expect(of('www.google.co.uk')).toBe('search');
    expect(of('www.baidu.com')).toBe('search');
    expect(of('cn.bing.com')).toBe('search');
    expect(of('www.sogou.com')).toBe('search');
    expect(of('mail.google.com')).toBe('email');
    expect(of('translate.google.com')).toBe('referral');
    expect(of('www.facebook.com')).toBe('social');
    expect(of('x.com')).toBe('social');
    expect(of('news.ycombinator.com')).toBe('social');
    expect(of('unknown.example.org')).toBe('referral');
    expect(classifyTraffic(acquisition({ utmSource: 'chatgpt' }), DEFAULT_TRAFFIC_RULES)).toBe('ai');
    expect(classifyTraffic(acquisition({ utmSource: 'nl', utmMedium: 'newsletter' }), DEFAULT_TRAFFIC_RULES)).toBe('email');
    expect(classifyTraffic(acquisition({ utmSource: 'bing', utmMedium: 'cpc' }), DEFAULT_TRAFFIC_RULES)).toBe('paid');
    expect(classifyTraffic(acquisition({ clickIds: ['msclkid'] }), DEFAULT_TRAFFIC_RULES)).toBe('paid');
  });
});

describe('single source of truth guard', () => {
  it('ensures neither backend keeps a duplicated local copy of traffic-core or traffic-default-rules', () => {
    expect(existsSync(new URL('./traffic-core.ts', import.meta.url))).toBe(false);
    expect(existsSync(new URL('./traffic-default-rules.ts', import.meta.url))).toBe(false);
    expect(existsSync(new URL('../../api/src/core/traffic/traffic-core.ts', import.meta.url))).toBe(false);
    expect(existsSync(new URL('../../api/src/core/traffic/traffic-default-rules.ts', import.meta.url))).toBe(false);
    expect(existsSync(new URL('../../../packages/shared/src/domain/traffic/traffic-core.ts', import.meta.url))).toBe(true);
    expect(existsSync(new URL('../../../packages/shared/src/domain/traffic/traffic-default-rules.ts', import.meta.url))).toBe(true);
  });
});

describe('ownAffiliateCode', () => {
  it('reads the partner code off the storefront\u2019s own referral link', () => {
    expect(ownAffiliateCode('/en/r/ABC123')).toBe('ABC123');
    expect(ownAffiliateCode('/zh-Hans/r/summer-42/')).toBe('SUMMER-42');
    expect(ownAffiliateCode('/r/abc12')).toBe('ABC12');
  });

  it('is null for any other path', () => {
    for (const path of ['/en/products', '/en/r/ab', '/en/r/has%20space', '/en/ref/abcd', '/en/rr/abcd', '/en/r', '/', 'en/r/abcd']) {
      expect(ownAffiliateCode(path), path).toBeNull();
    }
    expect(ownAffiliateCode(null)).toBeNull();
    expect(ownAffiliateCode(undefined)).toBeNull();
  });
});

describe('the default channel lists', () => {
  it('are a well-formed rules document', () => {
    expect(DEFAULT_TRAFFIC_RULES.version).toBe(2);
    expect(parseTrafficRules(DEFAULT_TRAFFIC_RULES)).toEqual(DEFAULT_TRAFFIC_RULES);
  });

  it('name the channels in the order the report shows them', () => {
    expect(TRAFFIC_CHANNELS).toEqual(['paid', 'affiliate', 'ai', 'search', 'social', 'email', 'campaign', 'referral', 'direct']);
  });

  it('keep a partner\u2019s link out of the paid lists', () => {
    expect(DEFAULT_TRAFFIC_RULES.paidMediums).not.toContain('affiliate');
    expect(DEFAULT_TRAFFIC_RULES.affiliateMediums).toContain('affiliate');
  });

  it('only rule on click parameters the tracker reports', () => {
    const reported = TRAFFIC_CLICK_PARAMS.map((name) => name.toLowerCase());
    for (const name of [...DEFAULT_TRAFFIC_RULES.paidClickParams, ...DEFAULT_TRAFFIC_RULES.affiliateClickParams]) {
      expect(reported, name).toContain(name);
    }
  });

  it('never let a search engine or an assistant swallow a social network or a webmail client', () => {
    // `tieba.baidu.com` is a community under a search engine's domain: it has to be excluded from search to be reached.
    for (const list of ['social', 'email'] as const) {
      for (const host of DEFAULT_TRAFFIC_RULES[list]) {
        if (trafficHostMatches(host, DEFAULT_TRAFFIC_RULES.search)) {
          expect(trafficHostMatches(host, DEFAULT_TRAFFIC_RULES.searchExclude), host).toBe(true);
        }
        expect(trafficHostMatches(host, DEFAULT_TRAFFIC_RULES.ai), host).toBe(false);
      }
    }
    // E-mail is told before social, so the other way round is fine: `mail.naver.com` is a webmail client under a portal.
    for (const host of DEFAULT_TRAFFIC_RULES.social) {
      expect(trafficHostMatches(host, DEFAULT_TRAFFIC_RULES.email), host).toBe(false);
    }
  });

  it('cover the mainstream sources of each kind', () => {
    const cases: [string, TrafficAcquisition, TrafficChannel][] = [
      ['ChatGPT', acquisition({ referrerHost: 'chatgpt.com' }), 'ai'],
      ['Gemini', acquisition({ referrerHost: 'gemini.google.com' }), 'ai'],
      ['Copilot', acquisition({ referrerHost: 'copilot.microsoft.com' }), 'ai'],
      ['DeepSeek', acquisition({ referrerHost: 'chat.deepseek.com' }), 'ai'],
      ['Doubao', acquisition({ referrerHost: 'www.doubao.com' }), 'ai'],
      ['Qwen', acquisition({ referrerHost: 'tongyi.aliyun.com' }), 'ai'],
      ['Google', acquisition({ referrerHost: 'www.google.com.hk' }), 'search'],
      ['Bing', acquisition({ referrerHost: 'cn.bing.com' }), 'search'],
      ['DuckDuckGo', acquisition({ referrerHost: 'duckduckgo.com' }), 'search'],
      ['Naver', acquisition({ referrerHost: 'search.naver.com' }), 'search'],
      ['Yahoo Japan', acquisition({ referrerHost: 'search.yahoo.co.jp' }), 'search'],
      ['Yandex', acquisition({ referrerHost: 'yandex.ru' }), 'search'],
      ['Baidu', acquisition({ referrerHost: 'www.baidu.com' }), 'search'],
      ['Sogou', acquisition({ referrerHost: 'm.sogou.com' }), 'search'],
      ['360', acquisition({ referrerHost: 'www.so.com' }), 'search'],
      ['Quark', acquisition({ referrerHost: 'quark.sm.cn' }), 'search'],
      ['Facebook', acquisition({ referrerHost: 'm.facebook.com' }), 'social'],
      ['Instagram', acquisition({ referrerHost: 'l.instagram.com' }), 'social'],
      ['X', acquisition({ referrerHost: 't.co' }), 'social'],
      ['LinkedIn', acquisition({ referrerHost: 'lnkd.in' }), 'social'],
      ['Pinterest', acquisition({ referrerHost: 'pin.it' }), 'social'],
      ['Reddit', acquisition({ referrerHost: 'old.reddit.com' }), 'social'],
      ['YouTube', acquisition({ referrerHost: 'm.youtube.com' }), 'social'],
      ['TikTok', acquisition({ referrerHost: 'www.tiktok.com' }), 'social'],
      ['Telegram', acquisition({ referrerHost: 't.me' }), 'social'],
      ['WhatsApp', acquisition({ referrerHost: 'web.whatsapp.com' }), 'social'],
      ['LINE', acquisition({ referrerHost: 'line.me' }), 'social'],
      ['WeChat', acquisition({ referrerHost: 'mp.weixin.qq.com' }), 'social'],
      ['Weibo', acquisition({ referrerHost: 'weibo.cn' }), 'social'],
      ['Zhihu', acquisition({ referrerHost: 'zhuanlan.zhihu.com' }), 'social'],
      ['Xiaohongshu', acquisition({ referrerHost: 'xhslink.com' }), 'social'],
      ['Bilibili', acquisition({ referrerHost: 'b23.tv' }), 'social'],
      ['Douyin', acquisition({ referrerHost: 'v.douyin.com' }), 'social'],
      ['Qzone', acquisition({ referrerHost: 'qzone.qq.com' }), 'social'],
      ['Naver Cafe', acquisition({ referrerHost: 'cafe.naver.com' }), 'social'],
      ['Baidu Tieba', acquisition({ referrerHost: 'tieba.baidu.com' }), 'social'],
      ['TripAdvisor', acquisition({ referrerHost: 'www.tripadvisor.com' }), 'social'],
      ['Gmail', acquisition({ referrerHost: 'mail.google.com' }), 'email'],
      ['Outlook', acquisition({ referrerHost: 'outlook.live.com' }), 'email'],
      ['QQ Mail', acquisition({ referrerHost: 'mail.qq.com' }), 'email'],
      ['163 Mail', acquisition({ referrerHost: 'mail.163.com' }), 'email'],
      ['Yandex Mail', acquisition({ referrerHost: 'mail.yandex.ru' }), 'email'],
      ['Mailchimp', acquisition({ referrerHost: 'us1.list-manage.com' }), 'email'],
      ['Google Ads', acquisition({ clickIds: ['gclid'] }), 'paid'],
      ['Microsoft Ads', acquisition({ clickIds: ['msclkid'] }), 'paid'],
      ['TikTok Ads', acquisition({ clickIds: ['ttclid'] }), 'paid'],
      ['Tencent Ads', acquisition({ clickIds: ['gdt_vid'] }), 'paid'],
      ['Baidu Baike is a site, not a search', acquisition({ referrerHost: 'baike.baidu.com' }), 'referral'],
      ['ShareASale', acquisition({ referrerHost: 'www.shareasale.com' }), 'affiliate'],
      ['Taobao affiliates', acquisition({ referrerHost: 'uland.taobao.com' }), 'affiliate'],
      ['JD affiliates', acquisition({ referrerHost: 'u.jd.com' }), 'affiliate'],
      ['an affiliate medium', acquisition({ utmMedium: 'affiliate' }), 'affiliate'],
    ];
    for (const [name, input, expected] of cases) {
      expect(classifyTraffic(input, DEFAULT_TRAFFIC_RULES), name).toBe(expected);
    }
  });
});
