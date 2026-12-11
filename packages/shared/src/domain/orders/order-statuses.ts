/**
 * The statuses an order list is read over, read the same way by both back-ends.
 *
 * `statuses` is a comma-separated list of order statuses, `COMPLETED,DELIVERED` for one. A store's
 * figures group statuses — its "completed" figure counts completed and delivered orders alike — and
 * the list of such a group is asked for under the same names, so the figure and the list beside it
 * are the same orders. A list over one status keeps `status`; the two are never sent together.
 */

/** Every status an order can have, as the order's own type lists them. */
const ORDER_STATUSES = ['PENDING', 'PAID', 'PROCESSING', 'COMPLETED', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'REFUNDED'] as const;

export type OrderStatusName = (typeof ORDER_STATUSES)[number];

/**
 * What came of reading the values: `statuses` is null when no list was asked for, and `error` says
 * why an asked-for list was refused. It is a plain shape rather than a union on `ok`, because a
 * back-end compiled without strict mode cannot tell the two members of such a union apart.
 */
export interface OrderStatusesResult {
  statuses: OrderStatusName[] | null;
  error: string | null;
}

/**
 * Reads the list and the single status. Neither is no filter at all; both together are refused, as is
 * a name that is not an order status. The names come back each once, in the order they were sent.
 */
export function parseOrderStatuses(
  statuses: string | null | undefined,
  status: string | null | undefined,
): OrderStatusesResult {
  const hasList = typeof statuses === 'string' && statuses !== '';
  const hasSingle = typeof status === 'string' && status !== '';
  if (!hasList) return { statuses: null, error: null };
  if (hasSingle) return { statuses: null, error: 'status and statuses cannot be used together' };
  const names = (statuses as string).split(',').map((name) => name.trim().toUpperCase()).filter((name) => name !== '');
  if (names.length === 0 || names.length > ORDER_STATUSES.length) {
    return { statuses: null, error: `statuses must name 1 to ${ORDER_STATUSES.length} order statuses, separated by commas` };
  }
  if (names.some((name) => !(ORDER_STATUSES as readonly string[]).includes(name))) {
    return { statuses: null, error: `statuses must be one of: ${ORDER_STATUSES.join(', ')}` };
  }
  return { statuses: Array.from(new Set(names)) as OrderStatusName[], error: null };
}
