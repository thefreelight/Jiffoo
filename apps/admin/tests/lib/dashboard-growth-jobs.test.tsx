import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { GrowthJobs } from '@/components/dashboard/overview/growth-jobs'

const report = vi.hoisted(() => ({ data: [] as unknown[], isError: false }))
vi.mock('@tanstack/react-query', () => ({ useQuery: () => report, useMutation: () => ({}) }))
vi.mock('@/lib/store', () => ({ useAuthStore: () => 'operator' }))
vi.mock('@/lib/api', () => ({}))
vi.mock('shared/src/i18n/react', () => ({ useLocale: () => 'en', useT: () => (key: string) => key }))

describe('growth jobs panel', () => {
  it('renders no control without grants and renders only granted forms, links and receipts', () => {
    const html = () => renderToStaticMarkup(<GrowthJobs />)
    expect(html()).toBe('')
    report.data = [{ slug: 'sample', label: 'Example', counts: { completed: 0 }, daily: false,
      fields: [{ key: 'platform', label: 'Channels', multiple: true, options: ['one', 'two'] }],
      jobs: [{ id: 'a', due: 0, input: { title: 'Example' }, state: 'pending', receipt: 'receipt-a' }] }]
    expect(html()).toContain('/en/plugins/sample')
    expect(html().match(/name="platform"/g)).toHaveLength(2)
    expect(html()).toContain('receipt-a')
    expect(html()).not.toContain('name="daily"')
    expect(html()).not.toContain('growth.cancel')
    report.isError = true
    expect(html()).toBe('')
  })
})
