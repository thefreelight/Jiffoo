/**
 * What a campaign page says about a promotion, in each storefront language. Every number and date here
 * comes from the promotion the store runs; the page keeps no copy of them. (The first version of the page
 * wrote "20% off" and "$16" into its own words; the sale moved to 15% and the words stayed — a page
 * promising one price over a checkout charging another.)
 */

export type CampaignLang = 'en' | 'hans' | 'hant' | 'ja' | 'ko' | 'fr' | 'de';

/** What the page needs to know about the promotion it describes. */
export interface CampaignPromotion {
  startsAt?: string;
  endsAt?: string;
  discountType: 'percent' | 'fixed';
  discountValue: number;
}

/** The page's language for a storefront locale. */
export function campaignLang(locale: string): CampaignLang {
  if (locale === 'zh-Hant' || locale === 'zh-HK') return 'hant';
  if (locale.startsWith('zh')) return 'hans';
  if (locale === 'ja' || locale === 'ko' || locale === 'fr' || locale === 'de') return locale;
  return 'en';
}

/**
 * The tag the core's promotion list knows a language by. It is not the page's short name: asked for "hans"
 * the core knows no banner and answers in English, so a Chinese page was titled in English.
 */
export function bannerLocale(lang: CampaignLang): string {
  return lang === 'hans' ? 'zh-Hans' : lang === 'hant' ? 'zh-Hant' : lang;
}

const YEAR: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'long', day: 'numeric' };
const MONTH: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric' };

/** How a language writes a date: the `Intl` locale and its pattern, or the words for a language that spaces them. */
const DATE: Record<CampaignLang, { locale: string; options: Intl.DateTimeFormatOptions }> = {
  en: { locale: 'en-US', options: { month: 'short', day: 'numeric', year: 'numeric' } },
  hans: { locale: 'zh-Hans', options: YEAR },
  hant: { locale: 'zh-Hant', options: YEAR },
  ja: { locale: 'ja-JP', options: YEAR },
  ko: { locale: 'ko-KR', options: YEAR },
  fr: { locale: 'fr-FR', options: { day: 'numeric', month: 'long', year: 'numeric' } },
  de: { locale: 'de-DE', options: { day: 'numeric', month: 'long', year: 'numeric' } },
};

/** The parentheses around "UTC": full-width in the languages that write them that way. */
const UTC: Record<CampaignLang, string> = {
  en: ' (UTC)', hans: '（UTC）', hant: '（UTC）', ja: '（UTC）', ko: ' (UTC)', fr: ' (UTC)', de: ' (UTC)',
};

function valid(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function year(date: Date, lang: CampaignLang, options: Intl.DateTimeFormatOptions = DATE[lang].options): string {
  return new Intl.DateTimeFormat(DATE[lang].locale, { timeZone: 'UTC', ...options }).format(date);
}

/** A date in Chinese with the spaces the page has always put between the numbers and the words. */
function spaced(text: string): string {
  return text.replace(/(\d+)(年|月)/g, '$1 $2 ').replace(/月 (\d+)日/g, '月 $1 日');
}

function print(date: Date, lang: CampaignLang): string {
  const text = year(date, lang);
  return lang === 'hans' || lang === 'hant' ? spaced(text) : text;
}

/** A date range with the clock times, in UTC; empty when the promotion does not say. */
export function campaignWindow(promotion: CampaignPromotion, lang: CampaignLang): string {
  const start = valid(promotion.startsAt);
  const end = valid(promotion.endsAt);
  if (!start || !end) return '';
  // A promotion ends at an instant — midnight starting the day after the last one. A shopper is told the
  // last day and its last minute, never a day on which nothing can be bought at the sale price.
  const lastMinute = new Date(end.getTime() - 60_000);
  const last = lang === 'ja' || lang === 'ko' ? year(lastMinute, lang, MONTH) : print(lastMinute, lang);
  return `${print(start, lang)} 00:00 — ${last} 23:59${UTC[lang]}`;
}

/**
 * How much the sale takes off everything it covers: "10% off", "9 折", "10 %". Chinese counts what is
 * paid, the rest count what is taken off, so 10% off is 9 折 and 15% off is 8.5 折.
 */
export function campaignDiscount(promotion: CampaignPromotion, lang: CampaignLang): string {
  if (promotion.discountType === 'fixed') return `$${promotion.discountValue}`;
  const off = Math.round(promotion.discountValue * 10) / 10;
  switch (lang) {
    case 'hans':
    case 'hant': {
      const paid = (100 - off) / 10;
      return `${Number.isInteger(paid) ? paid : paid.toFixed(1)} 折`;
    }
    case 'ja': return `${off}%オフ`;
    case 'ko': return `${off}% 할인`;
    case 'fr': return `${off} %`;
    case 'de': return `${off} %`;
    default: return `${off}% off`;
  }
}

/** The sentence that says when the sale runs and what it takes off; empty when the promotion does not say when. */
export function campaignDeal(promotion: CampaignPromotion, lang: CampaignLang): string {
  const window = campaignWindow(promotion, lang);
  if (!window) return '';
  const discount = campaignDiscount(promotion, lang);
  switch (lang) {
    case 'hans': return `${window}，参与活动的商品 ${discount}，各商品价格见下方卡片。`;
    case 'hant': return `${window}，參與活動的商品 ${discount}，各商品價格見下方卡片。`;
    case 'ja': return `${window}、対象の商品は${discount}です。各商品の価格は下のカードをご覧ください。`;
    case 'ko': return `${window}, 대상 상품은 ${discount}입니다. 상품별 가격은 아래 카드에서 확인하세요.`;
    case 'fr': return `${window} : ${discount} sur les produits concernés ; le prix de chacun est sur sa carte ci-dessous.`;
    case 'de': return `${window}: ${discount} auf die teilnehmenden Produkte; der Preis jedes Produkts steht auf seiner Karte unten.`;
    default: return `${window}: ${discount} on the participating products; each product's price is on its card below.`;
  }
}
