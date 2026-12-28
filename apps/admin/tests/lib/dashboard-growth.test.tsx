import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { GrowthPanel, hourlyPace, visibleMetrics } from '@/components/dashboard/overview/growth-panel'

const report = vi.hoisted(() => ({ data: [] as unknown[], isError: false }))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => report }))
vi.mock('@/lib/store', () => ({ useAuthStore: () => 'demo' }))
vi.mock('@/lib/api', () => ({}))
vi.mock('shared/src/i18n/react', () => ({ useLocale: () => 'en', useT: () => (key: string) => key }))

describe('growth dashboard', () => {
  it('rounds the remaining pace up and counts the last partial hour once', () => {
    expect(hourlyPace(21, new Date(2026, 11, 28, 14))).toBe(3)
    expect(hourlyPace(8, new Date(2026, 11, 28, 23, 59))).toBe(8)
    expect(hourlyPace(-5)).toBe(0)
  })
  it('keeps real zero and excludes unknown destinations and malformed values', () => {
    expect(visibleMetrics([null, { id: 'search', value: 0 }, { id: 'ai', value: -1 },
      { id: 'constructor', value: 1 }, { id: 'support', value: '2' }])).toEqual([{ id: 'search', value: 0 }])
    expect(visibleMetrics({})).toEqual([])
  })
  it('has no shell without grants, links only to granted destinations and drops stale data on errors', () => {
    expect(renderToStaticMarkup(<GrowthPanel />)).toBe('')
    report.data = [{ id: 'affiliate', value: 8 }]
    const html = renderToStaticMarkup(<GrowthPanel />)
    expect(html).toContain('/en/plugins/affiliate')
    expect(html).not.toContain('creator-crm')
    expect(html).not.toContain('/analytics/traffic')
    report.isError = true
    expect(renderToStaticMarkup(<GrowthPanel />)).toBe('')
  })
})
