/**
 * The creation-time range an order list is read over, read the same way by both back-ends.
 *
 * `createdFrom` and `createdTo` are inclusive. Each is either a calendar day (`2026-12-01`, taken as a
 * whole UTC day) or a date-time that carries its offset (`2026-12-01T00:00:00.000Z`,
 * `2026-12-01T08:00:00+08:00`). An interface that shows times in the merchant's own zone sends the two
 * bounds it worked out there; one that only has days sends days. Either way the range comes back in one
 * canonical form, so the store compares like with like.
 */

export interface OrderCreatedRange {
  createdFrom: string;
  createdTo: string;
}

/**
 * What came of reading the two values: `range` is null when no range was asked for, and `error` says
 * why an asked-for range was refused. It is a plain shape rather than a union on `ok`, because a
 * back-end compiled without strict mode cannot tell the two members of such a union apart.
 */
export interface OrderCreatedRangeResult {
  range: OrderCreatedRange | null;
  error: string | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/** One bound as a canonical UTC instant; null when it is not a real day and time. */
function bound(value: string, end: boolean): string | null {
  const day = DAY.test(value) ? `${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z` : INSTANT.test(value) ? value : null;
  if (day === null) return null;
  const time = Date.parse(day);
  if (!Number.isFinite(time)) return null;
  const canonical = new Date(time).toISOString();
  // A day that is not in its month rolls over into the next one instead of failing to parse.
  return canonical.slice(0, 10) === value.slice(0, 10) ? canonical : null;
}

/** Reads the two query values. No filter at all when both are absent; never one without the other. */
export function parseOrderCreatedRange(
  createdFrom: string | null | undefined,
  createdTo: string | null | undefined,
): OrderCreatedRangeResult {
  const hasFrom = typeof createdFrom === 'string' && createdFrom !== '';
  const hasTo = typeof createdTo === 'string' && createdTo !== '';
  if (!hasFrom && !hasTo) return { range: null, error: null };
  if (!hasFrom || !hasTo) return { range: null, error: 'createdFrom and createdTo are required together' };
  const from = bound(createdFrom as string, false);
  const to = bound(createdTo as string, true);
  if (!from || !to) {
    return { range: null, error: 'createdFrom and createdTo must each be a calendar day (YYYY-MM-DD) or an ISO 8601 date-time with its offset' };
  }
  if (from > to) return { range: null, error: 'createdFrom must not be after createdTo' };
  return { range: { createdFrom: from, createdTo: to }, error: null };
}
