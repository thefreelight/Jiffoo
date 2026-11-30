import { promotionFor, saleUnitPrice, type ActivePromotion } from '@/lib/active-promotions';
import type { CampaignCard } from './BlackFridayPageClient';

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
