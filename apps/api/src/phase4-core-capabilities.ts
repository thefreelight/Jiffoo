import { AddressBookService } from './core/account/address-book';
import { CartService } from './core/cart/service';
import { invalidateCustomerQuotes } from './core/checkout';
import { finishGuestCartMerge, lockGuestCartPrincipal, wasGuestCartMerged } from './core/guest/principal';
import { guestSessionCookie, guestSessionDigest, guestOrderAccessDigest, requireGuestOrderAccess, requireGuestSession, resolveGuestMerge } from './core/guest/service';
import { OrderService } from './core/order/service';
import { previewOrderPlacement } from './core/order/pipeline';
import { CreateOrderSchema } from './core/order/types';
import { normalizeOrderIdempotencyKey } from './core/order/idempotency';
import { validatePurchaseOrigin } from './core/plugin-pages/service';
import { registerPhase4Core } from './core/shared/phase4-boundaries';
import { createAttributionService } from './core/attribution/service';
import { attributionProviderAdapter } from './core/extensions/runtime/attribution-provider';

export type { OrderPlacementBinding, OrderPlacementBuyer } from './core/order/pipeline';
export type { GuestAccess } from './core/guest/service';
export type { CreateOrderRequest } from './core/order/types';

const capabilities = {
  quoteAttribution: createAttributionService(attributionProviderAdapter).orderAttribution,
  finishGuestCartMerge, lockGuestCartPrincipal, wasGuestCartMerged, guestSessionCookie, guestSessionDigest,
  guestOrderAccessDigest, requireGuestOrderAccess, requireGuestSession, resolveGuestMerge,
  closeCart: CartService.closeCart, invalidateCustomerQuotes,
  resolveForQuote: AddressBookService.resolveForQuote, validatePurchaseOrigin,
  placeConfirmedOrder: OrderService.placeConfirmedOrder.bind(OrderService), getOrderById: OrderService.getOrderById.bind(OrderService),
  previewOrderPlacement, CreateOrderSchema, normalizeOrderIdempotencyKey,
};

export type Phase4CoreCapabilities = typeof capabilities;

export function initializePhase4CoreCapabilities() {
  registerPhase4Core(capabilities);
}
