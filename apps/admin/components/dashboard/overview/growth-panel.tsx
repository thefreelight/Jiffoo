'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Bot, Headset, MousePointerClick, Search, ShoppingBag, Users } from 'lucide-react'
import { useLocale, useT } from 'shared/src/i18n/react'
import { apiClient, unwrapApiResponse } from '@/lib/api'
import { useAuthStore } from '@/lib/store'
import { SectionCard } from './section-card'

const traffic = '/analytics/traffic'
const metrics = {
  visits: [MousePointerClick, traffic, 'bg-blue-50 text-blue-600'],
  search: [Search, traffic, 'bg-green-50 text-green-600'],
  ai: [Bot, traffic, 'bg-violet-50 text-violet-600'],
  creator: [Users, '/plugins/creator-crm', 'bg-orange-50 text-orange-600'],
  affiliate: [ShoppingBag, '/plugins/affiliate', 'bg-orange-50 text-orange-600'],
  support: [Headset, '/support', 'bg-blue-50 text-blue-600'],
} as const
type Id = keyof typeof metrics
type Row = { id: Id; value: number }

export function visibleMetrics(value: unknown): Row[] {
  if (!Array.isArray(value)) return []
  return value.filter(row => row && typeof row.id === 'string' &&
    Object.prototype.hasOwnProperty.call(metrics, row.id) && Number.isSafeInteger(row.value) && row.value >= 0)
}

export function hourlyPace(remaining: number, now = new Date()) {
  const midnight = new Date(now)
  midnight.setHours(24, 0, 0, 0)
  return Math.ceil(Math.max(0, remaining) / Math.max(1, (midnight.getTime() - now.getTime()) / 3600000))
}

export function Goal({ storageKey, value, name }: { storageKey: string; value: number; name: string }) {
  const t = useT()
  const [target, setTarget] = useState(() => {
    try { return Number(localStorage.getItem(storageKey)) || 0 } catch { return 0 }
  })
  const [edit, setEdit] = useState(false)
  const [failed, setFailed] = useState(false)
  if (edit) return (
    <form className="mt-2 flex flex-wrap items-center gap-2 text-xs" onSubmit={event => {
      event.preventDefault()
      const next = Number(new FormData(event.currentTarget).get('target'))
      if (!Number.isSafeInteger(next) || next < 0) return
      try {
        if (next) localStorage.setItem(storageKey, String(next))
        else localStorage.removeItem(storageKey)
        setFailed(false)
      } catch { setFailed(true) }
      setTarget(next)
      setEdit(false)
    }}>
      <input autoFocus aria-label={name} className="w-24 rounded-lg border p-1" name="target" type="number"
        min="1" max="999999999" defaultValue={target || ''} placeholder={t('merchant.dashboard.growth.goal')} />
      <button className="text-blue-600">{t('merchant.dashboard.growth.save')}</button>
      <button type="button" onClick={() => setEdit(false)}>{t('merchant.dashboard.growth.cancel')}</button>
    </form>
  )
  return (
    <div className="mt-2 text-xs text-slate-500">
      {target > 0 && <>
        <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-blue-50">
          <div className="h-full rounded-full bg-blue-500" style={{ width: Math.min(100, value / target * 100) + '%' }} />
        </div>
        <span>{value >= target ? t('merchant.dashboard.growth.done') :
          t('merchant.dashboard.growth.remaining') + ' ' + (target - value).toLocaleString()} · </span>
      </>}
      <button className="text-blue-600" onClick={() => setEdit(true)}>
        {t('merchant.dashboard.growth.goal')} {target ? target.toLocaleString() : '+'}
      </button>
      {target > value && <p className="mt-1">{t('merchant.dashboard.growth.pace')} {hourlyPace(target - value).toLocaleString()}</p>}
      {failed && <p>{t('merchant.dashboard.growth.temporary')}</p>}
    </div>
  )
}

export function GrowthPanel() {
  const userId = useAuthStore(state => state.user?.id)
  const locale = useLocale()
  const t = useT()
  const report = useQuery({
    queryKey: ['dashboard-growth', userId],
    enabled: !!userId,
    gcTime: 0,
    retry: false,
    refetchInterval: 120_000,
    refetchOnWindowFocus: 'always',
    queryFn: async () => visibleMetrics(unwrapApiResponse(await apiClient.get(
      '/admin/market/growth?tz=' + (-new Date().getTimezoneOffset()),
    ))),
  })
  if (!userId || report.isError || !report.data?.length) return null
  return (
    <SectionCard title={t('merchant.dashboard.growth.title')}>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {report.data.map(({ id, value }) => {
          const [Icon, href, tone] = metrics[id]
          const label = t('merchant.dashboard.growth.' + id)
          return (
            <div className="rounded-2xl border border-slate-100 p-4" key={id}>
              <Link href={'/' + locale + href} className="flex items-center gap-3 text-sm font-medium text-slate-600 hover:text-blue-600">
                <span className={'rounded-xl p-2 ' + tone}><Icon className="size-5" /></span>
                {label}<ArrowRight className="ml-auto size-4" />
              </Link>
              <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900">{value.toLocaleString()}</div>
              <Goal storageKey={'growth:' + userId + ':' + id} value={value} name={label} />
            </div>
          )
        })}
      </div>
      <p className="mt-3 text-xs text-slate-500">{t('merchant.dashboard.growth.note')}</p>
    </SectionCard>
  )
}
