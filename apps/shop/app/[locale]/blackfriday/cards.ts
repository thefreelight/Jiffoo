import { getActivePromotions, promotionFor, saleUnitPrice, type ActivePromotion } from '@/lib/active-promotions';
import { bannerLocale, campaignDeal, campaignWindow, campaignLang, type CampaignLang } from './campaign';
import type { CampaignCard, CampaignWords } from './BlackFridayPageClient';

// The two products the promotion covers, at their list prices. Keep in step with the promotion's product ids.
export const CARDS: Array<Pick<CampaignCard, 'id' | 'name' | 'listPrice'>> = [
  { id: 'odoo-product-6', name: 'BOKMOO Card', listPrice: 20 },
  { id: 'odoo-product-7', name: 'Bokmoo Bluetooth Card', listPrice: 40 },
];

/** Each card with the price it sells at now: under the promotion that covers it, or at list price off a sale. */
export function priceCards(cards: Array<Pick<CampaignCard, 'id' | 'name' | 'listPrice'>>, promotions: ActivePromotion[] | null): CampaignCard[] {
  return cards.map((card) => {
    const promotion = promotionFor(promotions, card.id);
    return { ...card, salePrice: promotion ? saleUnitPrice(promotion, card.listPrice) : null };
  });
}

/**
 * The words of the page, from the promotion the cards are under. The page describes one sale: the first
 * promotion that covers a card on it. Its banner comes in the language the list was asked for; a banner
 * that language does not have falls back to English.
 */
export function campaignWords(cards: CampaignCard[], promotion: ActivePromotion | null, lang: CampaignLang): CampaignWords {
  const banner = promotion?.banner;
  return {
    title: nonBlank(banner?.title) ?? fallbackTitle(lang),
    window: promotion ? campaignWindow(promotion, lang) : '',
    cta: nonBlank(banner?.cta) ?? fallbackCta(lang),
    deal: promotion ? campaignDeal(promotion, lang) : '',
  };
}

/** The promotion the page describes: the first one running that covers a card on it. */
export function campaignPromotion(promotions: ActivePromotion[] | null, cards: Array<Pick<CampaignCard, 'id'>>): ActivePromotion | null {
  for (const card of cards) {
    const promotion = promotionFor(promotions, card.id);
    if (promotion) return promotion;
  }
  return null;
}

function nonBlank(value: string | undefined | null): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Said when the sale has no banner in this language: the sale runs, so the page still leads somewhere. */
function fallbackTitle(lang: CampaignLang): string {
  switch (lang) {
    case 'hans': return '门店促销活动';
    case 'hant': return '門市促銷活動';
    case 'ja': return 'キャンペーン実施中';
    case 'ko': return '프로모션 진행 중';
    case 'fr': return 'Offre en cours';
    case 'de': return 'Aktuelle Aktion';
    default: return 'Current sale';
  }
}

function fallbackCta(lang: CampaignLang): string {
  switch (lang) {
    case 'hans': return '查看活动价';
    case 'hant': return '查看活動價';
    case 'ja': return 'セールを見る';
    case 'ko': return '세일 보기';
    case 'fr': return 'Voir l’offre';
    case 'de': return 'Zum Angebot';
    default: return 'Shop the sale';
  }
}

/** What the page shows: the cards at the price they sell at now, and the words of the sale. */
export interface CampaignPage {
  cards: CampaignCard[];
  words: CampaignWords;
}

/**
 * The page for a storefront locale: the promotions read in the language the core knows (the banner comes
 * in that language), then the cards and the words. The server page and its test both come through here,
 * so what the test reads is what the page asks for.
 */
export async function campaignPage(locale: string): Promise<CampaignPage> {
  const lang = campaignLang(locale);
  const promotions = await getActivePromotions({ locale: bannerLocale(lang) });
  const cards = priceCards(CARDS, promotions);
  return { cards, words: campaignWords(cards, campaignPromotion(promotions, CARDS), lang) };
}
