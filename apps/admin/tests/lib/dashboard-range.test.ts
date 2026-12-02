import { describe, expect, it } from 'vitest'
import { customRangeComplete, DEFAULT_RANGE, toRangeQuery, utcToday } from '../../components/dashboard/overview/dashboard-range-picker'

describe('dashboard range selection', () => {
  it('asks the core for the tab days, or for the two ends', () => {
    expect(toRangeQuery(DEFAULT_RANGE)).toEqual({ kind: 'tab', days: 30 })
    expect(toRangeQuery({ kind: 'tab', days: 7, labelKey: 'k', labelFallback: '7' })).toEqual({ kind: 'tab', days: 7 })
    expect(toRangeQuery({ kind: 'custom', from: '2026-11-01', to: '2026-11-30' })).toEqual({ kind: 'custom', from: '2026-11-01', to: '2026-11-30' })
  })

  it('is complete only once a custom range has two real days in order', () => {
    expect(customRangeComplete({ kind: 'tab', days: 30, labelKey: 'k', labelFallback: '' })).toBe(false)
    expect(customRangeComplete({ kind: 'custom', from: '2026-11-01', to: '' })).toBe(false)
    expect(customRangeComplete({ kind: 'custom', from: '2026-11-20', to: '2026-11-01' })).toBe(false)
    expect(customRangeComplete({ kind: 'custom', from: '2026-13-01', to: '2026-11-01' })).toBe(false)
    expect(customRangeComplete({ kind: 'custom', from: '2026-11-01', to: '2026-11-30' })).toBe(true)
  })

  it('names today in UTC', () => {
    expect(utcToday(new Date('2026-11-28T23:30:00Z'))).toBe('2026-11-28')
    expect(utcToday(new Date('2026-12-01T00:00:01Z'))).toBe('2026-12-01')
  })
})
