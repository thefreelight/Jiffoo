/**
 * The period the orders list is read over: a named period from a menu, or two dates.
 * The dates are typed beside the button rather than in the menu, so the keyboard stays
 * with the field being filled in.
 */

'use client'

import { useState, type KeyboardEvent } from 'react'
import { CalendarDays, Check, ChevronDown, X } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  presetRange,
  rangeLabel,
  localDay,
  customRange,
  type OrderRangeFilter,
  type OrderRangePreset,
} from '@/lib/order-created-range'
import { cn } from '@/lib/utils'

const PERIODS: Array<{ id: OrderRangePreset; key: string; fallback: string }> = [
  { id: 'all', key: 'merchant.pages.rangeAll', fallback: '全部时间' },
  { id: 'today', key: 'merchant.pages.rangeToday', fallback: '今天' },
  { id: 'last7', key: 'merchant.pages.rangeLast7', fallback: '近 7 天' },
  { id: 'last30', key: 'merchant.pages.rangeLast30', fallback: '近 30 天' },
  { id: 'thisMonth', key: 'merchant.pages.rangeThisMonth', fallback: '本月' },
  { id: 'lastMonth', key: 'merchant.pages.rangeLastMonth', fallback: '上月' },
]

interface OrderRangePickerProps {
  value: OrderRangeFilter
  onChange: (next: OrderRangeFilter) => void
  getText: (key: string, fallback: string) => string
}

export function OrderRangePicker({ value, onChange, getText }: OrderRangePickerProps) {
  // The two dates while they are being typed; null while none are.
  const [draft, setDraft] = useState<{ from: string; to: string } | null>(null)

  const today = localDay(new Date())
  const customText = getText('merchant.pages.rangeCustom', '自定义...')
  const chosen = PERIODS.find((period) => period.id === value.preset)
  const label = rangeLabel(value, chosen ? getText(chosen.key, chosen.fallback) : customText, today)
  // A period is on: the button says so in the colour the page uses for a filter that is active.
  const narrowed = value.preset !== 'all'

  const check = draft ? customRange(draft.from, draft.to) : null
  const message = check && !check.ok
    ? getText(
      check.reason === 'reversed' ? 'merchant.pages.rangeReversed' : 'merchant.pages.rangeIncomplete',
      check.reason === 'reversed' ? '开始日期不能晚于结束日期' : '请选择开始日期和结束日期',
    )
    : ''

  const startCustom = () => {
    const thisDay = localDay(new Date())
    // The period already chosen when it has days, and this month so far otherwise.
    setDraft(value.fromDay && value.toDay ? { from: value.fromDay, to: value.toDay } : { from: `${thisDay.slice(0, 8)}01`, to: thisDay })
  }

  const apply = () => {
    if (!check?.ok) return
    onChange(check.filter)
    setDraft(null)
  }

  const onDraftKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      apply()
    }
    if (event.key === 'Escape') setDraft(null)
  }

  const dateField = (side: 'from' | 'to') => (
    <input
      type="date"
      value={draft?.[side] ?? ''}
      data-testid={`orders-range-${side}`}
      aria-label={getText(side === 'from' ? 'merchant.pages.rangeFrom' : 'merchant.pages.rangeTo', side === 'from' ? '开始日期' : '结束日期')}
      onChange={(event) => (draft ? setDraft({ ...draft, [side]: event.target.value }) : null)}
      onKeyDown={onDraftKey}
      className="h-9 rounded-lg border border-[#eef1f6] bg-white px-2 text-sm text-slate-700 outline-none transition-colors focus:border-blue-300"
    />
  )

  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="orders-range">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="orders-range-trigger"
            title={label}
            className={cn(
              'inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-sm font-medium transition-colors',
              narrowed
                ? 'border-blue-200 bg-blue-50 text-blue-700 hover:bg-blue-100'
                : 'border-[#eef1f6] bg-white text-slate-600 hover:bg-slate-50',
            )}
          >
            <CalendarDays className={cn('h-4 w-4', narrowed ? 'text-blue-500' : 'text-slate-400')} />
            {label}
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44 rounded-lg">
          {PERIODS.map((period) => {
            const selected = value.preset === period.id
            return (
              <DropdownMenuItem
                key={period.id}
                data-testid={`orders-range-${period.id}`}
                onSelect={() => { setDraft(null); onChange(presetRange(period.id)) }}
                className={cn('cursor-pointer text-sm', selected && 'font-semibold text-blue-600')}
              >
                <span className="w-4">{selected ? <Check className="h-3.5 w-3.5" /> : null}</span>
                {getText(period.key, period.fallback)}
              </DropdownMenuItem>
            )
          })}
          <DropdownMenuSeparator className="my-1" />
          <DropdownMenuItem
            data-testid="orders-range-custom"
            onSelect={startCustom}
            className={cn('cursor-pointer text-sm', value.preset === 'custom' && 'font-semibold text-blue-600')}
          >
            <span className="w-4">{value.preset === 'custom' ? <Check className="h-3.5 w-3.5" /> : null}</span>
            {customText}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {draft ? (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="orders-range-dates">
          {dateField('from')}
          <span className="text-xs text-slate-400">–</span>
          {dateField('to')}
          <button
            type="button"
            onClick={apply}
            disabled={!check?.ok}
            data-testid="orders-range-apply"
            className="inline-flex h-9 items-center rounded-lg bg-slate-800 px-3 text-sm font-medium text-white transition-colors hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {getText('merchant.pages.rangeApply', '应用')}
          </button>
          <button
            type="button"
            onClick={() => setDraft(null)}
            aria-label={getText('merchant.pages.rangeClose', '关闭')}
            title={getText('merchant.pages.rangeClose', '关闭')}
            data-testid="orders-range-close"
            className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
          {message ? (
            <span role="alert" data-testid="orders-range-message" className="text-xs text-amber-600">{message}</span>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
