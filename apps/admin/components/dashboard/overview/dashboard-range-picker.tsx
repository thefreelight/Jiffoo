/**
 * The period the overview is read over: one of the chart's ranges, or two dates.
 * Every figure on the page follows it — the cards, the trend and the best
 * sellers — so a month can be read as a month, for a dividend or a report.
 */

'use client'

import { useT } from 'shared/src/i18n/react'
import type { DashboardRangeQuery } from '@/lib/api'
import { cn } from '@/lib/utils'

export type DashboardRangeSelection =
  | { kind: 'tab'; days: 7 | 30 | 90 | 365; labelKey: string; labelFallback: string }
  | { kind: 'custom'; from: string; to: string }

const TABS = [
  { days: 7, labelKey: 'merchant.dashboard.overview.range7d', labelFallback: '7天' } as const,
  { days: 30, labelKey: 'merchant.dashboard.overview.range30d', labelFallback: '30天' } as const,
  { days: 90, labelKey: 'merchant.dashboard.overview.range90d', labelFallback: '90天' } as const,
  { days: 365, labelKey: 'merchant.dashboard.overview.range1y', labelFallback: '1年' } as const,
]

export const DEFAULT_RANGE: DashboardRangeSelection = { kind: 'tab', ...TABS[1] }

/** What the core is asked for a selection. */
export function toRangeQuery(selection: DashboardRangeSelection): DashboardRangeQuery {
  return selection.kind === 'custom' ? { kind: 'custom', from: selection.from, to: selection.to } : { kind: 'tab', days: selection.days }
}

/** Today as `YYYY-MM-DD` in UTC, the days the figures are counted in. */
export function utcToday(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10)
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

/** A custom range is complete once both ends are real days and the start is not after the end. */
export function customRangeComplete(selection: DashboardRangeSelection): selection is { kind: 'custom'; from: string; to: string } {
  return selection.kind === 'custom' && ISO_DAY.test(selection.from) && ISO_DAY.test(selection.to) && selection.from <= selection.to
}

interface DashboardRangePickerProps {
  selection: DashboardRangeSelection
  onChange: (next: DashboardRangeSelection) => void
  testId?: string
}

export function DashboardRangePicker({ selection, onChange, testId = 'dashboard-range' }: DashboardRangePickerProps) {
  const t = useT()
  const getText = (key: string, fallback: string) => {
    const translated = t ? t(key) : key
    return translated === key ? fallback : translated
  }
  const today = utcToday()

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid={testId}>
      <span className="mr-1 text-xs font-medium text-slate-500">
        {getText('merchant.dashboard.overview.rangeLabel', '统计时间段')}
      </span>
      <div className="flex items-center rounded-lg border border-[#eef1f6] bg-[#f8fafc] p-0.5">
        {TABS.map((tab) => (
          <button
            key={tab.days}
            type="button"
            onClick={() => onChange({ kind: 'tab', ...tab })}
            data-range={tab.days}
            aria-pressed={selection.kind === 'tab' && selection.days === tab.days}
            className={cn(
              'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              selection.kind === 'tab' && selection.days === tab.days ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800',
            )}
          >
            {getText(tab.labelKey, tab.labelFallback)}
          </button>
        ))}
        <button
          type="button"
          onClick={() => onChange({ kind: 'custom', from: selection.kind === 'custom' ? selection.from : today.slice(0, 8) + '01', to: selection.kind === 'custom' ? selection.to : today })}
          data-range="custom"
          aria-pressed={selection.kind === 'custom'}
          className={cn(
            'rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
            selection.kind === 'custom' ? 'bg-white text-blue-600 shadow-sm' : 'text-slate-500 hover:text-slate-800',
          )}
        >
          {getText('merchant.dashboard.overview.rangeCustom', '自定义')}
        </button>
      </div>
      {selection.kind === 'custom' ? (
        <div className="flex items-center gap-1.5 text-xs text-slate-600">
          <input
            type="date"
            value={selection.from}
            max={selection.to || today}
            onChange={(event) => onChange({ kind: 'custom', from: event.target.value, to: selection.to })}
            aria-label={getText('merchant.dashboard.overview.rangeFrom', '开始日期')}
            data-testid="dashboard-range-from"
            className="rounded-md border border-[#eef1f6] bg-white px-2 py-1 text-xs text-slate-800 outline-none focus:border-blue-300"
          />
          <span>–</span>
          <input
            type="date"
            value={selection.to}
            min={selection.from}
            max={today}
            onChange={(event) => onChange({ kind: 'custom', from: selection.from, to: event.target.value })}
            aria-label={getText('merchant.dashboard.overview.rangeTo', '结束日期')}
            data-testid="dashboard-range-to"
            className="rounded-md border border-[#eef1f6] bg-white px-2 py-1 text-xs text-slate-800 outline-none focus:border-blue-300"
          />
          <span className="text-[11px] text-slate-400">{getText('merchant.dashboard.overview.rangeUtc', '按 UTC 日计')}</span>
        </div>
      ) : null}
    </div>
  )
}

/** The cards' label for a selection: the tab's days, or the two dates. */
export function rangeLabel(selection: DashboardRangeSelection, texts: { d7: string; d30: string; d90: string; d1y: string; custom: (from: string, to: string) => string }): string {
  if (selection.kind === 'custom') return texts.custom(selection.from, selection.to)
  return { 7: texts.d7, 30: texts.d30, 90: texts.d90, 365: texts.d1y }[selection.days]
}
