/**
 * What an order is for the store's figures.
 *
 * `normal` is a sale. `gift` is something given away — a sample, a review unit, a replacement — and
 * `test` is the store trying its own checkout. Both are orders: they are fulfilled, they take stock
 * and they stay in the orders list. Neither is a sale: the figures that count sales leave them out
 * and show them beside the sales, so the three together still add up to everything that was paid.
 */

export const ORDER_KINDS = ['normal', 'gift', 'test'] as const;

export type OrderKind = (typeof ORDER_KINDS)[number];

export const NORMAL_ORDER_KIND: OrderKind = 'normal';

/** The kind a value names; null when it names none. */
export function parseOrderKind(value: unknown): OrderKind | null {
  return typeof value === 'string' && (ORDER_KINDS as readonly string[]).includes(value) ? (value as OrderKind) : null;
}

/** The kind as it is read back from the store; anything the store does not know is an ordinary order. */
export function orderKindOf(value: unknown): OrderKind {
  return parseOrderKind(value) ?? NORMAL_ORDER_KIND;
}
