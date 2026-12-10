/**
 * What an order is for the store's figures, as the orders pages read and set it.
 *
 * A sale, a gift or a test. An administrator sets it from an order's row or
 * from its page, and the core writes every change down. The pages offer the
 * setting only where the core that answered knows of kinds — it says so by
 * the kind on each order it returns.
 */

import { isAdminApiError } from './api'
import type { OrderKind } from './types'

/**
 * Whether the dialog stays open after a change was not made. The core's refusal is its answer
 * for this order — there is nothing to send again — so the dialog steps aside and the page shows
 * what the core said. A request that got no answer at all keeps the dialog, to be sent again.
 */
export function keepsKindDialogOpen(error: unknown): boolean {
  return !isAdminApiError(error) || error.code === 'REQUEST_FAILED' || error.code === 'UNKNOWN_ERROR'
}

/** The filter of the orders list: every order, or the ones of one kind. */
export type OrderKindFilter = 'all' | OrderKind

/**
 * The kind an order was read with. Null when the core that answered does not
 * know of kinds: an order then arrives without one.
 */
export function orderKindOf(order: { kind?: unknown } | null | undefined): OrderKind | null {
  const kind = order?.kind
  return kind === 'normal' || kind === 'gift' || kind === 'test' ? kind : null
}

/**
 * Whether the core that answered a list can mark orders. It says so by the
 * kind on its orders; an empty list says nothing, and the list then does not
 * offer what it could not check.
 */
export function canMarkOrders(orders: ReadonlyArray<{ kind?: unknown }>): boolean {
  return orders.some((order) => orderKindOf(order) !== null)
}

/** The kinds an order of this kind can still be made into. */
export function otherKinds(kind: OrderKind): OrderKind[] {
  return ['gift', 'test', 'normal'].filter((candidate): candidate is OrderKind => candidate !== kind)
}

/** The query a list is read with for a kind filter: none for every kind of order. */
export function kindQuery(kind: OrderKindFilter): { kind?: OrderKind } {
  return kind === 'all' ? {} : { kind }
}

/** The kind column of the export. A sale reads `sale`, beside `gift` and `test`. */
export function kindForExport(kind: OrderKind | null): string {
  return kind === 'gift' || kind === 'test' ? kind : 'sale'
}

type KindLine = { nameKey: string; fallback: string }

/** How a kind is named on the screen; each line is looked up by its key where it is drawn. */
export const KIND_LINES: Record<OrderKind, KindLine> = {
  normal: { nameKey: 'merchant.orders.kind.normal', fallback: '销售订单' },
  gift: { nameKey: 'merchant.orders.kind.gift', fallback: '赠送' },
  test: { nameKey: 'merchant.orders.kind.test', fallback: '测试' },
}

/** The lines of the kind filter of the orders list: every kind of order, then one kind each. */
export const ORDER_KIND_FILTERS: ReadonlyArray<{ value: OrderKindFilter; labelKey: string; fallback: string }> = [
  { value: 'all', labelKey: 'merchant.pages.kindAll', fallback: '全部类型' },
  { value: 'normal', labelKey: 'merchant.orders.kind.normal', fallback: '销售订单' },
  { value: 'gift', labelKey: 'merchant.orders.kind.gift', fallback: '赠送' },
  { value: 'test', labelKey: 'merchant.orders.kind.test', fallback: '测试' },
]

type KindActionLine = KindLine & { titleKey: string; titleFallback: string }

/**
 * What making an order into a kind is called: on the menu that starts it, and
 * at the head of the dialog that confirms it.
 */
export const KIND_ACTION_LINES: Record<OrderKind, KindActionLine> = {
  normal: { nameKey: 'merchant.orders.kind.unmark', fallback: '取消标记', titleKey: 'merchant.orders.kind.unmarkTitle', titleFallback: '取消标记' },
  gift: { nameKey: 'merchant.orders.kind.markGift', fallback: '标记为赠送', titleKey: 'merchant.orders.kind.giftTitle', titleFallback: '把这单标记为赠送' },
  test: { nameKey: 'merchant.orders.kind.markTest', fallback: '标记为测试订单', titleKey: 'merchant.orders.kind.testTitle', titleFallback: '把这单标记为测试订单' },
}
