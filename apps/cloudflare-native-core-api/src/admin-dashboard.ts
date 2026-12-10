import { type NativeAuthEnv } from './auth';
import { ADMIN_PERMISSIONS } from '../../../packages/shared/src/domain/rbac';
import { orderKindOf } from '../../../packages/shared/src/domain/orders';
import { requireAdminPermission } from './admin-access';

type DashboardEnv = NativeAuthEnv & { DB: D1Database };

/**
 * An order counts toward sales once its payment went through, minus whatever
 * was refunded after. What decides this is the payment record, never the
 * order's status: an administrator can issue an unpaid order by hand (a test
 * plan, a sample), which moves the order to DELIVERED while nothing was paid,
 * and a partially refunded order keeps its status while part of its money went
 * back. Unpaid checkouts are orders, but not sales.
 *
 * A sale is also more than a paid order: an administrator can mark a paid order
 * a gift (a sample, a review unit) or a test, and every figure that counts sales
 * leaves those out. They are not lost — `sales` in the response says what the
 * gifts and the tests were paid, beside the sales, and the three together are
 * everything that was paid.
 */
const PAID_PAYMENT_SQL = "('PAID', 'PARTIALLY_REFUNDED')";
/**
 * The paid orders, each with what it really brought in: its total less the
 * refunds that were requested or completed, in the currency it was paid in.
 * An order without a payment record has paid nothing and is not selected.
 */
const PAID_ORDERS_SQL = `SELECT s.id, s.payload,
       json_extract(s.payload, '$.createdAt') AS createdAt,
       json_extract(s.payload, '$.currency') AS currency,
       COALESCE(m.order_kind, 'normal') AS kind,
       json_extract(s.payload, '$.totalAmount') - COALESCE(refunded.amount, 0) AS netAmount
  FROM native_order_snapshots s
  JOIN native_order_metadata m ON m.order_id = s.id
  LEFT JOIN (SELECT order_id, SUM(amount) AS amount FROM native_refunds
              WHERE status IN ('PENDING', 'COMPLETED') GROUP BY order_id) refunded ON refunded.order_id = s.id
  WHERE json_valid(s.payload) AND m.payment_status IN ${PAID_PAYMENT_SQL}`;
/**
 * Of the paid orders, the ones that are sales. A gift or a test may well have
 * been paid for — with a discount, with the store's own card — and is still not
 * business: every figure that counts sales is read over these rows alone.
 */
const SALE_ORDERS_SQL = `SELECT * FROM (${PAID_ORDERS_SQL}) WHERE kind = 'normal'`;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Midnight UTC on the day that holds `now`. */
export function utcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function shiftDays(day: Date, days: number): Date {
  return new Date(day.getTime() + days * DAY_MS);
}

function dayKey(day: Date): string {
  return day.toISOString().slice(0, 10);
}

/** One period of the overview figures and of the best sellers: the default range of the cards. */
export const PERIOD_DAYS = 30;
/** Days of daily figures the chart works from: a year, and the year before it to compare against. */
export const SERIES_DAYS = 730;
/** The ranges the overview can be read over, by the number of days they cover; the chart's tabs. */
export const RANGE_DAYS = [7, 30, 90, 365] as const;
export type RangeDays = (typeof RANGE_DAYS)[number];

export interface DashboardRange {
  /** First day counted, `YYYY-MM-DD`, inclusive. */
  from: string;
  /** Last day counted, `YYYY-MM-DD`, inclusive (today, unless a given end came sooner). */
  to: string;
  /** Number of days from `from` through `to`; what the same period before it is compared against. */
  days: number;
  /** `days` when the range is one of the chart's tabs, `custom` when its ends were given. */
  kind: RangeDays | 'custom';
}

const MAX_RANGE_DAYS = 366;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The period the figures are read over: a whole number of UTC days ending
 * today (the default is the thirty the cards have always shown), or the days
 * between two given dates. Either way `days` is the exact number of days counted. A day after today has not happened yet and is read
 * as today; a start after the end, or a range past the chart's year, is not a
 * range and falls back to the default.
 */
export function dashboardRange(search: URLSearchParams, now: Date): DashboardRange {
  const today = utcDayStart(now);
  const dayAt = (day: Date) => dayKey(day);
  const make = (from: Date, until: Date, kind: DashboardRange['kind']): DashboardRange => {
    const days = Math.round((until.getTime() - from.getTime()) / DAY_MS);
    return { from: dayAt(from), to: dayAt(shiftDays(until, -1)), days, kind };
  };
  const parseDay = (value: string | null): Date | null => {
    if (!value || !ISO_DAY.test(value)) return null;
    const date = new Date(`${value}T00:00:00Z`);
    return Number.isNaN(date.getTime()) ? null : date;
  };
  const fromDay = parseDay(search.get('from'));
  const untilDay = parseDay(search.get('to'));
  if (fromDay && untilDay) {
    // The end is read as the day after the last one counted; a date past today stops at today.
    const until = untilDay < fromDay ? null : shiftDays(untilDay > today ? today : untilDay, 1);
    if (until && until.getTime() - fromDay.getTime() <= MAX_RANGE_DAYS * DAY_MS) return make(fromDay, until, 'custom');
  }
  const days = Number(search.get('days'));
  if ((RANGE_DAYS as readonly number[]).includes(days)) {
    // Thirty days is thirty: today and the twenty-nine before it, not the thirty-one the cards used to count.
    return make(shiftDays(today, -(days - 1)), shiftDays(today, 1), days as RangeDays);
  }
  return make(shiftDays(today, -(PERIOD_DAYS - 1)), shiftDays(today, 1), PERIOD_DAYS);
}

export interface DailySalesRow {
  day: string | null;
  currency: string | null;
  orders: number | null;
  revenue: number | null;
}

export interface SalesSeriesPoint {
  /** UTC calendar day, `YYYY-MM-DD`. */
  day: string;
  revenue: number;
  orders: number;
}

export interface DashboardPeriod {
  days: number;
  /** The currency most paid revenue came in over the chart window. */
  currency: string;
  revenue: { current: number; previous: number };
  orders: { current: number; previous: number };
  newCustomers: { current: number; previous: number };
}

export interface SalesByKindRow {
  kind: string | null;
  currency: string | null;
  orders: number | null;
  revenue: number | null;
}

/** The paid orders of one kind: how many, and what they were paid in the currency the scope is reported in. */
export interface PaidOfAKind { orders: number; revenue: number }

export interface SalesByKind {
  /** The currency the three amounts are in. */
  currency: string;
  /** The sales: what the cards, the chart and the best sellers are read over. */
  normal: PaidOfAKind;
  gift: PaidOfAKind;
  test: PaidOfAKind;
}

/**
 * The paid orders of one scope by kind. Orders count in any currency; revenue is
 * summed in the one currency the scope is reported in, as the sales figures are —
 * so `normal` here is the sales figure of that scope, and the three together are
 * what was paid in it.
 */
export function salesByKind(rows: SalesByKindRow[], currency: string): SalesByKind {
  const sum: Record<'normal' | 'gift' | 'test', PaidOfAKind> = {
    normal: { orders: 0, revenue: 0 },
    gift: { orders: 0, revenue: 0 },
    test: { orders: 0, revenue: 0 },
  };
  for (const row of rows) {
    const ofKind = sum[orderKindOf(row.kind)];
    ofKind.orders += Number(row.orders ?? 0);
    if ((row.currency || '') === currency) ofKind.revenue += Number(row.revenue ?? 0);
  }
  return {
    currency,
    normal: { orders: sum.normal.orders, revenue: round2(sum.normal.revenue) },
    gift: { orders: sum.gift.orders, revenue: round2(sum.gift.revenue) },
    test: { orders: sum.test.orders, revenue: round2(sum.test.revenue) },
  };
}

/**
 * The currency the paid orders of a scope are reported in: the one its sales are
 * in — so the sales figure of the scope and its `normal` are the same number — and,
 * before the first sale, the one its paid orders are mostly in, so that a store
 * which has only placed test orders still sees what they were paid.
 */
export function paidOrdersCurrency(rows: SalesByKindRow[], salesCurrency: string): string {
  return rows.some((row) => orderKindOf(row.kind) === 'normal') ? salesCurrency : mainCurrency(rows);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Change from the earlier figure to the later one in percent; undefined when there is no earlier figure. */
export function percentChange(current: number, previous: number): number | undefined {
  if (!previous) return undefined;
  return ((current - previous) / previous) * 100;
}

/**
 * Turns the per-day, per-currency rows the database returns into the daily
 * series and the two-period figures the overview shows. The series starts where
 * `range` says (the start of the period before the one shown, at the earliest)
 * and ends today; orders count in any currency, revenue is summed and compared
 * in the store's main currency only.
 */
export function buildSalesAnalytics(
  rows: DailySalesRow[],
  range: DashboardRange,
  now: Date,
  newCustomers: { current: number; previous: number },
): { series: SalesSeriesPoint[]; period: DashboardPeriod } {
  const today = utcDayStart(now);
  // A tab draws the chart's full year (its other tabs read the same series); a custom range draws
  // its own period and the one before it — or the full year, when that is shorter than the two.
  const tabFirstDay = shiftDays(today, -(SERIES_DAYS - 1));
  const twoPeriodsFirst = shiftDays(new Date(`${range.from}T00:00:00Z`), -range.days);
  const firstDay = range.kind === 'custom' && twoPeriodsFirst > tabFirstDay ? twoPeriodsFirst : tabFirstDay;
  // The series runs to the range's last day, which is today for a tab and may be in the past for a
  // range given by its ends (a closed month, read for a dividend).
  const lastDay = range.to;
  const seriesDays = Math.round((new Date(`${lastDay}T00:00:00Z`).getTime() - firstDay.getTime()) / DAY_MS) + 1;
  const currentStart = range.from;
  const currentUntil = lastDay;
  const previousStart = dayKey(shiftDays(new Date(`${range.from}T00:00:00Z`), -range.days));

  const byDay = new Map<string, { orders: number; revenue: Map<string, number> }>();
  const revenueByCurrency = new Map<string, number>();
  for (const row of rows) {
    // Rows outside the window (a clock skew, an order back-dated) are not drawn.
    if (!row.day || row.day < dayKey(firstDay) || row.day > lastDay) continue;
    let entry = byDay.get(row.day);
    if (!entry) {
      entry = { orders: 0, revenue: new Map() };
      byDay.set(row.day, entry);
    }
    const revenue = Number(row.revenue ?? 0);
    entry.orders += Number(row.orders ?? 0);
    const currency = row.currency || '';
    entry.revenue.set(currency, (entry.revenue.get(currency) ?? 0) + revenue);
    revenueByCurrency.set(currency, (revenueByCurrency.get(currency) ?? 0) + revenue);
  }

  let currency = 'USD';
  let best = -1;
  for (const [code, revenue] of revenueByCurrency) {
    if (code && revenue > best) {
      best = revenue;
      currency = code;
    }
  }

  const series: SalesSeriesPoint[] = [];
  let revenueCurrent = 0;
  let revenuePrevious = 0;
  let ordersCurrent = 0;
  let ordersPrevious = 0;
  for (let index = 0; index < seriesDays; index += 1) {
    const key = dayKey(shiftDays(firstDay, index));
    const entry = byDay.get(key);
    const revenue = entry?.revenue.get(currency) ?? 0;
    series.push({ day: key, revenue: round2(revenue), orders: entry?.orders ?? 0 });
    if (key >= currentStart) {
      if (key <= currentUntil) {
        revenueCurrent += revenue;
        ordersCurrent += entry?.orders ?? 0;
      }
    } else if (key >= previousStart) {
      revenuePrevious += revenue;
      ordersPrevious += entry?.orders ?? 0;
    }
  }

  return {
    series,
    period: {
      days: range.days,
      currency,
      revenue: { current: round2(revenueCurrent), previous: round2(revenuePrevious) },
      orders: { current: ordersCurrent, previous: ordersPrevious },
      newCustomers,
    },
  };
}

/** Which currency holds the most paid revenue; the platform default when nothing has been sold. */
export function mainCurrency(rows: Array<{ currency: string | null; revenue: number | null }>): string {
  let currency = 'USD';
  let best = -1;
  for (const row of rows) {
    const revenue = Number(row.revenue ?? 0);
    if (row.currency && revenue > best) {
      best = revenue;
      currency = row.currency;
    }
  }
  return currency;
}

export async function tryNativeAdminDashboard(request: Request, env: DashboardEnv): Promise<Response | null> {
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.pathname !== '/api/v1/admin/dashboard') return null;
  const dashboardGate = await requireAdminPermission(request, env, ADMIN_PERMISSIONS.DASHBOARD_READ);
  if (!dashboardGate.ok) return dashboardGate.response;

  const now = new Date();
  const range = dashboardRange(url.searchParams, now);
  // Everything the period covers is read off the range itself, so the cards, the best sellers and
  // the new-customer counts all speak about the same days; buildSalesAnalytics closes the period on its last day.
  const currentFrom = new Date(`${range.from}T00:00:00Z`);
  const previousFrom = shiftDays(currentFrom, -range.days);
  const dayOf = (day: Date) => day.toISOString().slice(0, 10);
  // The daily rows start where the chart does — the chart's full year back — and earlier only when
  // a custom range's own "period before" reaches beyond it. buildSalesAnalytics trims to what it draws.
  const chartFirstDay = shiftDays(utcDayStart(now), -(SERIES_DAYS - 1));
  const seriesStart = (range.kind === 'custom' && previousFrom < chartFirstDay ? previousFrom : chartFirstDay).toISOString();

  const [users, orders, products, daily, newCustomersNow, newCustomersBefore, bestSellers, allTimeRevenue, byStatusRows, recent, periodByKind, allTimeByKind, markedRows] = await Promise.all([
    env.DB.prepare("SELECT COUNT(*) AS count FROM native_users WHERE role = 'USER'").first<{ count: number }>(),
    env.DB.prepare('SELECT COUNT(*) AS count FROM native_order_snapshots').first<{ count: number }>(),
    env.DB.prepare("SELECT payload FROM core_api_snapshots WHERE request_path = '/api/v1/products' LIMIT 1").first<{ payload: string }>(),
    // Paid orders per UTC day and currency, net of refunds, for the chart and the two periods.
    env.DB.prepare(
      `SELECT substr(day.createdAt, 1, 10) AS day,
              day.currency AS currency,
              COUNT(*) AS orders,
              SUM(day.netAmount) AS revenue
       FROM (${SALE_ORDERS_SQL}) day
       WHERE day.createdAt >= ?1
       GROUP BY day, currency`,
    ).bind(seriesStart).all<DailySalesRow>(),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM native_users WHERE role = 'USER' AND substr(migrated_at, 1, 10) >= ?1",
    ).bind(range.from).first<{ count: number }>(),
    env.DB.prepare(
      "SELECT COUNT(*) AS count FROM native_users WHERE role = 'USER' AND substr(migrated_at, 1, 10) >= ?1 AND substr(migrated_at, 1, 10) < ?2",
    ).bind(dayOf(previousFrom), range.from).first<{ count: number }>(),
    // Units of each product in paid orders: the current period, and the one before it.
    env.DB.prepare(
      `SELECT json_extract(item.value, '$.productId') AS productId,
              json_extract(item.value, '$.productName') AS name,
              SUM(CASE WHEN day.createdAt >= ?2 THEN COALESCE(json_extract(item.value, '$.quantity'), 0) ELSE 0 END) AS sold,
              SUM(CASE WHEN day.createdAt < ?2 THEN COALESCE(json_extract(item.value, '$.quantity'), 0) ELSE 0 END) AS previousSold
       FROM (${SALE_ORDERS_SQL}) day, json_each(day.payload, '$.items') AS item
       WHERE day.createdAt >= ?1
       GROUP BY productId
       ORDER BY sold DESC, previousSold DESC, productId
       LIMIT 5`,
    ).bind(previousFrom.toISOString(), currentFrom.toISOString()).all<{
      productId: string | null; name: string | null; sold: number | null; previousSold: number | null;
    }>(),
    env.DB.prepare(
      `SELECT day.currency AS currency, SUM(day.netAmount) AS revenue
       FROM (${SALE_ORDERS_SQL}) day
       GROUP BY currency`,
    ).all<{ currency: string | null; revenue: number | null }>(),
    env.DB.prepare('SELECT status, COUNT(*) AS n FROM native_order_snapshots GROUP BY status').all<{ status: string; n: number }>(),
    // The newest orders by the time they were placed, with who placed them and what each is for the figures.
    env.DB.prepare(
      `SELECT s.payload AS payload, u.email AS email, u.username AS username, m.order_kind AS kind
       FROM native_order_snapshots s
       LEFT JOIN native_users u ON u.id = s.user_id
       LEFT JOIN native_order_metadata m ON m.order_id = s.id
       WHERE json_valid(s.payload)
       ORDER BY json_extract(s.payload, '$.createdAt') DESC
       LIMIT 5`,
    ).all<{ payload: string; email: string | null; username: string | null; kind: string | null }>(),
    // What the gifts and the tests of the period were paid, beside the sales: every paid order by kind and currency.
    env.DB.prepare(
      `SELECT day.kind AS kind, day.currency AS currency, COUNT(*) AS orders, SUM(day.netAmount) AS revenue
       FROM (${PAID_ORDERS_SQL}) day
       WHERE substr(day.createdAt, 1, 10) >= ?1 AND substr(day.createdAt, 1, 10) <= ?2
       GROUP BY day.kind, day.currency`,
    ).bind(range.from, range.to).all<SalesByKindRow>(),
    // The same over all time, and how many orders carry each mark, paid or not.
    env.DB.prepare(
      `SELECT day.kind AS kind, day.currency AS currency, COUNT(*) AS orders, SUM(day.netAmount) AS revenue
       FROM (${PAID_ORDERS_SQL}) day
       GROUP BY day.kind, day.currency`,
    ).all<SalesByKindRow>(),
    env.DB.prepare(
      "SELECT order_kind AS kind, COUNT(*) AS orders FROM native_order_metadata WHERE order_kind IS NOT NULL AND order_kind != 'normal' GROUP BY order_kind",
    ).all<{ kind: string | null; orders: number | null }>(),
  ]);

  let productCount = 0;
  if (products?.payload) {
    try {
      const envelope = JSON.parse(products.payload) as { data?: unknown[] | { items?: unknown[] } };
      productCount = Array.isArray(envelope.data) ? envelope.data.length : Array.isArray(envelope.data?.items) ? envelope.data.items.length : 0;
    } catch { productCount = 0; }
  }
  const ordersByStatus: Record<string, number> = {};
  for (const row of byStatusRows.results) ordersByStatus[row.status] = Number(row.n);

  const revenueRows = allTimeRevenue.results;
  const currency = mainCurrency(revenueRows);
  const mainRevenue = revenueRows.find((row) => row.currency === currency);
  // How many orders carry each mark, paid or not; the figures beside it say what they were paid.
  const marked = { gift: 0, test: 0 };
  for (const row of markedRows.results) {
    const kind = orderKindOf(row.kind);
    if (kind !== 'normal') marked[kind] = Number(row.orders ?? 0);
  }
  const { series, period } = buildSalesAnalytics(daily.results, range, now, {
    current: Number(newCustomersNow?.count ?? 0),
    previous: Number(newCustomersBefore?.count ?? 0),
  });
  const topProducts = bestSellers.results.flatMap((row) => {
    const sold = Math.round(Number(row.sold ?? 0));
    const previousSold = Math.round(Number(row.previousSold ?? 0));
    // A product that sold nothing in either period only got here by a data quirk.
    if (sold + previousSold === 0) return [];
    return [{ productId: String(row.productId ?? ''), name: String(row.name ?? ''), sold, previousSold }];
  });
  const recentOrders = recent.results.flatMap((row) => {
    try {
      const order = JSON.parse(row.payload) as Record<string, unknown>;
      // Who placed it, for the list only; nothing else about the account leaves the database here.
      return [{ ...order, customer: { email: row.email, username: row.username }, kind: orderKindOf(row.kind) }];
    } catch {
      return [];
    }
  });

  return Response.json({ success: true, data: {
    metrics: {
      totalRevenue: round2(Number(mainRevenue?.revenue ?? 0)), totalOrders: Number(orders?.count ?? 0), totalProducts: productCount,
      totalUsers: Number(users?.count ?? 0), currency, totalRevenueTrend: 0,
      totalOrdersTrend: 0, totalProductsTrend: 0, totalUsersTrend: 0,
    },
    ordersByStatus,
    recentOrders,
    range: { from: range.from, to: range.to, days: range.days, kind: range.kind },
    period,
    sales: {
      period: salesByKind(periodByKind.results, paidOrdersCurrency(periodByKind.results, period.currency)),
      allTime: salesByKind(allTimeByKind.results, paidOrdersCurrency(allTimeByKind.results, currency)),
      marked,
    },
    series,
    topProducts,
  } }, { headers: { 'x-jiffoo-runtime': 'cloudflare-native-d1-admin-dashboard' } });
}
