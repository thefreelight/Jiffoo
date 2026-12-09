/**
 * The period the orders list is read over: one the merchant names, or two dates.
 * A period is worked out once, when it is chosen, into the first and the last moment of its
 * days — so the list does not slide under the merchant while the page stays open — and those
 * two moments are what the core is asked for. The days are the browser's own.
 */

export type OrderRangePreset = 'all' | 'today' | 'last7' | 'last30' | 'thisMonth' | 'lastMonth'

export interface OrderRangeFilter {
  preset: OrderRangePreset | 'custom'
  /** The first and the last day of the period. Absent for `all`. */
  fromDay?: string
  toDay?: string
  /** The first and the last moment of those days, both included. Absent for `all`. */
  createdFrom?: string
  createdTo?: string
}

export interface OrderRangeQuery {
  createdFrom?: string
  createdTo?: string
}

export const ALL_TIME: OrderRangeFilter = { preset: 'all' }

const DAY = /^\d{4}-\d{2}-\d{2}$/
type NamedPeriod = Exclude<OrderRangePreset, 'all'>

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

/** A moment's day in the browser's own zone, as `YYYY-MM-DD`. */
export function localDay(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** The local midnight a day starts with; null when the text is not a day in the calendar. */
function startOfDay(day: string): Date | null {
  if (!DAY.test(day)) return null
  const [year, month, date] = day.split('-').map(Number)
  // The month as the calendar writes it; the clock counts the months from zero.
  const start = new Date(year, month - 1, date)
  return localDay(start) === day ? start : null
}

/** The days, and the first and the last moment of them, in the browser's own zone. */
function period(fromDay: string, toDay: string): OrderRangeFilter | null {
  const first = startOfDay(fromDay)
  const last = startOfDay(toDay)
  if (!first || !last) return null
  // A day is as long as its zone says it is: it ends the instant before the next one starts.
  const afterLast = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1)
  return {
    preset: 'custom',
    fromDay,
    toDay,
    createdFrom: first.toISOString(),
    createdTo: new Date(afterLast.getTime() - 1).toISOString(),
  }
}

/** A named period as it stands on the day of `now`. */
export function presetRange(preset: OrderRangePreset, now: Date = new Date()): OrderRangeFilter {
  if (preset === 'all') return { preset }
  const year = now.getFullYear()
  const month = now.getMonth()
  const today = new Date(year, month, now.getDate())
  const starts: Record<NamedPeriod, Date> = {
    today,
    last7: new Date(year, month, now.getDate() - 6),
    last30: new Date(year, month, now.getDate() - 29),
    thisMonth: new Date(year, month, 1),
    lastMonth: new Date(year, month - 1, 1),
  }
  // The two month periods are whole months; the others end with today.
  const ends: Record<NamedPeriod, Date> = {
    today,
    last7: today,
    last30: today,
    thisMonth: new Date(year, month + 1, 0),
    lastMonth: new Date(year, month, 0),
  }
  const range = period(localDay(starts[preset]), localDay(ends[preset]))
  // Its days come from a calendar, so they are always days in it.
  return range ? { ...range, preset } : { preset }
}

export type CustomRangeCheck =
  | { ok: true; filter: OrderRangeFilter }
  | { ok: false; reason: 'incomplete' | 'reversed' }

/** Two days as the merchant typed them. Both are needed, and the first may not be after the last. */
export function customRange(fromDay: string, toDay: string): CustomRangeCheck {
  if (!startOfDay(fromDay) || !startOfDay(toDay)) return { ok: false, reason: 'incomplete' }
  if (fromDay > toDay) return { ok: false, reason: 'reversed' }
  const range = period(fromDay, toDay)
  return range ? { ok: true, filter: range } : { ok: false, reason: 'incomplete' }
}

/** What goes with the list request. Nothing for `all`: the core then lists every order. */
export function rangeQuery(filter: OrderRangeFilter): OrderRangeQuery {
  return filter.createdFrom && filter.createdTo
    ? { createdFrom: filter.createdFrom, createdTo: filter.createdTo }
    : {}
}

/** `12/1`, or `12/1/2025` for a day in another year than the one `today` is in. */
export function shortDay(day: string, today: string): string {
  const [year, month, date] = day.split('-')
  const written = `${Number(month)}/${Number(date)}`
  return year === today.slice(0, 4) ? written : `${written}/${year}`
}

/** What the picker's button says: a period's name and its days, or the days alone when custom. */
export function rangeLabel(filter: OrderRangeFilter, name: string, today: string): string {
  if (!filter.fromDay || !filter.toDay) return name
  const days = filter.fromDay === filter.toDay
    ? shortDay(filter.fromDay, today)
    : `${shortDay(filter.fromDay, today)} - ${shortDay(filter.toDay, today)}`
  return filter.preset === 'custom' ? days : `${name} · ${days}`
}
