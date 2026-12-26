// Human-readable 18-digit numeric order numbers: <YYYYMMDD><10 random digits>,
// e.g. 202612208731629405.
//
// The date is the order's UTC creation day, followed by 10 cryptographically
// random digits. native_order_snapshots.order_number is the canonical copy
// (UNIQUE, indexed); the payload JSON mirrors it under `orderNumber` as a
// string so 18-digit values never lose precision. Historical orders keep their
// original numbers; orders that predate migration 0083 are NULL there and are
// numbered lazily the first time an order read touches them.

export interface OrderNumberEnv {
  DB: D1Database;
  // Retained for backward compatibility with existing instance configs.
  ORDER_NUMBER_PREFIX?: string;
}

/** Column subset of native_order_snapshots that numbering reads. */
export interface OrderNumberRow {
  id?: unknown;
  payload: string;
  order_number?: unknown;
  imported_at?: unknown;
}

export const ORDER_NUMBER_RANDOM_DIGITS = 10;
const MAX_ALLOCATION_ATTEMPTS = 5;

/** UTC calendar day of `date`, as YYYYMMDD. */
export function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10).replaceAll('-', '');
}

/** Generates `digits` cryptographically random decimal digits (0-9). */
export function randomDigits(digits = ORDER_NUMBER_RANDOM_DIGITS): string {
  const bytes = new Uint8Array(digits);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < digits; i += 1) {
    // Reject values >= 250 to avoid modulo bias (250 is a multiple of 10).
    let b = bytes[i]!;
    while (b >= 250) {
      const single = new Uint8Array(1);
      crypto.getRandomValues(single);
      b = single[0]!;
    }
    out += String(b % 10);
  }
  return out;
}

export function formatNumericOrderNumber(day: string, suffix = randomDigits()): string {
  return `${day}${suffix}`;
}

/**
 * UTC day (YYYYMMDD) of an order timestamp; null when it is missing or not a
 * date. A timestamp without a zone is read as UTC, like the worker clock.
 */
export function orderDay(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const zoned = text.replace(' ', 'T');
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(text)
    ? `${text}T00:00:00Z`
    : /(Z|[+-]\d{2}:?\d{2})$/i.test(zoned) ? zoned : `${zoned}Z`);
  return Number.isFinite(date.getTime()) ? utcDay(date) : null;
}

const CHECK_ORDER_NUMBER_EXISTS_SQL = `SELECT 1 AS found FROM native_order_snapshots WHERE order_number = ?1 LIMIT 1`;

async function generateUniqueOrderNumber(db: D1Database, day: string, used?: Set<string>): Promise<string | null> {
  for (let attempt = 0; attempt < MAX_ALLOCATION_ATTEMPTS; attempt += 1) {
    const candidate = formatNumericOrderNumber(day);
    if (used?.has(candidate)) continue;
    const existing = await db.prepare(CHECK_ORDER_NUMBER_EXISTS_SQL).bind(candidate).first<{ found: number }>();
    if (!existing) {
      used?.add(candidate);
      return candidate;
    }
  }
  return null;
}

/**
 * Number for an order created at `createdAt`. Returns null (and logs) when no
 * unique number could be allocated, so the caller can still create the order
 * and the lazy numbering on first read catches up.
 */
export async function allocateOrderNumber(env: OrderNumberEnv, createdAt: string | Date): Promise<string | null> {
  const day = orderDay(createdAt) ?? utcDay(new Date());
  try {
    const number = await generateUniqueOrderNumber(env.DB, day);
    if (number === null) throw new Error('order number allocation exhausted retry attempts');
    return number;
  } catch (error) {
    console.error(JSON.stringify({
      message: 'native order number allocation failed',
      day,
      error: error instanceof Error ? error.message : String(error),
    }));
    return null;
  }
}

// Numbers one order that has none. The `order_number IS NULL` guard makes it
// a no-op once any request has numbered the order, and the payload copy is
// only added when the payload carries no number, so an existing number is
// never rewritten. json_valid keeps a corrupt payload from failing the
// statement, and with it the surrounding batch.
const NUMBER_LEGACY_ORDER_SQL = `UPDATE native_order_snapshots
  SET order_number = ?1,
      payload = CASE
        WHEN json_valid(payload) AND json_type(payload) = 'object'
             AND COALESCE(json_extract(payload, '$.orderNumber'), '') = ''
          THEN json_set(payload, '$.orderNumber', ?1)
        ELSE payload
      END
  WHERE id = ?2 AND order_number IS NULL`;

// The payload lost its copy of an already issued number (a concurrent
// snapshot rewrite raced the statement above): restore it from the column,
// which is never touched here.
const RESTORE_PAYLOAD_NUMBER_SQL = `UPDATE native_order_snapshots
  SET payload = json_set(payload, '$.orderNumber', order_number)
  WHERE id = ?1 AND order_number IS NOT NULL
    AND CASE WHEN json_valid(payload)
         THEN json_type(payload) = 'object' AND COALESCE(json_extract(payload, '$.orderNumber'), '') = ''
         ELSE 0 END`;

function nonEmpty(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function storedRows(result: { meta?: { changes?: number } } | undefined): number {
  return result?.meta?.changes ?? 0;
}

/**
 * Puts each order's number on `orders[i]` (the parsed `rows[i].payload`),
 * issuing one — for the order's own creation day — when an order created
 * before numbering existed is read. Numbering must never break a read: on
 * any failure the orders are returned as stored and numbered on a later read.
 */
export async function attachOrderNumbers(
  env: OrderNumberEnv,
  rows: OrderNumberRow[],
  orders: Array<Record<string, unknown>>,
): Promise<void> {
  if (rows.length === 0) return;
  try {
    const restore: string[] = [];
    const unnumbered: Array<{ id: string; index: number; day: string }> = [];
    rows.forEach((row, index) => {
      const order = orders[index];
      const id = nonEmpty(row.id);
      if (!order || !id) return;
      const stored = nonEmpty(row.order_number);
      const inPayload = nonEmpty(order.orderNumber);
      if (stored) {
        if (inPayload !== stored) order.orderNumber = stored;
        if (!inPayload) restore.push(id);
      } else if (!inPayload) {
        // A number that only lives in the payload is an existing number: leave it.
        unnumbered.push({ id, index, day: orderDay(order.createdAt) ?? orderDay(row.imported_at) ?? utcDay(new Date()) });
      }
    });

    const used = new Set<string>();
    const issued: Array<{ index: number; number: string }> = [];
    const statements: D1PreparedStatement[] = [];
    for (const { id, index, day } of unnumbered) {
      const number = await generateUniqueOrderNumber(env.DB, day, used);
      if (number === null) continue;
      issued.push({ index, number });
      statements.push(env.DB.prepare(NUMBER_LEGACY_ORDER_SQL).bind(number, id));
    }
    for (const id of restore) statements.push(env.DB.prepare(RESTORE_PAYLOAD_NUMBER_SQL).bind(id));
    if (statements.length === 0) return;
    const results = await env.DB.batch(statements);
    // Only surface a number this request actually stored: a concurrent read
    // may have numbered the order first, with a different number.
    issued.forEach((item, position) => {
      if (storedRows(results[position]) > 0) orders[item.index].orderNumber = item.number;
    });
  } catch (error) {
    console.error(JSON.stringify({
      message: 'native order numbering failed',
      error: error instanceof Error ? error.message : String(error),
    }));
  }
}
