'use client'

import Link from 'next/link'
import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useLocale, useT } from 'shared/src/i18n/react'
import { apiClient, unwrapApiResponse } from '@/lib/api'
import { useAuthStore } from '@/lib/store'
import { GROWTH_ACTIONS } from '@/lib/native-plugin-pages/growth-actions'
import { Goal } from './growth-panel'
import { SectionCard } from './section-card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

interface Group {
  slug: string
  label: string
  fields: { key: string; label: string; options?: string[]; multiple?: boolean; max?: number; optional?: boolean }[]
  daily: boolean
  channels?: { platform: string; total: number }[]
  counts: { reported?: number; assets?: number; completed: number; mentions: number | null; citations: number | null }
  jobs: {
    id: string; due: number; state: string; summary: string; receipt?: string; input: Record<string, string>
  }[]
}
const path = '/admin/market/growth/jobs'
export function GrowthJobs() {
  const user = useAuthStore(state => state.user?.id)
  const locale = useLocale()
  const t = useT()
  const copy = (key: string) => t('merchant.dashboard.growth.' + key)
  const [selected, select] = useState('')
  const report = useQuery({
    queryKey: ['growth-jobs', user],
    enabled: !!user, gcTime: 0, retry: false,
    refetchInterval: 120000, refetchOnWindowFocus: 'always',
    queryFn: async () => unwrapApiResponse<Group[]>(await apiClient.get(path + '?tz=' + -new Date().getTimezoneOffset())),
  })
  const save = useMutation({
    mutationFn: async (body: Record<string, unknown>) => unwrapApiResponse(await apiClient.post(path, body)),
    retry: false,
    onSuccess: async () => { await report.refetch() },
  })
  const browser = useMutation({
    retry: false,
    mutationFn: async ({ slug, id }: { slug: string; id: string }) => {
      const action = GROWTH_ACTIONS[slug]
      const { claim, input } = unwrapApiResponse<{ claim: string; input: Record<string, string> }>(
        await apiClient.post(path, { slug, id, action: 'claim' }))
      const receipt = await action.publish(input)
      unwrapApiResponse(await apiClient.post(path, { slug, id, action: 'report', claim, receipt }))
    },
    onSettled: async () => { await report.refetch() },
  })
  if (!user || report.isError || !Array.isArray(report.data) || !report.data.length) return null
  const group = report.data.find(item => item.slug === selected) ?? report.data[0]
  const adapter = GROWTH_ACTIONS[group.slug]
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const input = Object.fromEntries(group.fields.map(field => [field.key, field.multiple ? data.getAll(field.key) : String(data.get(field.key) || '')]))
    const due = new Date(String(data.get('due'))).getTime()
    save.mutate({ slug: group.slug, due, input, daily: data.has('daily') }, { onSuccess: () => form.reset() })
  }
  return (
    <SectionCard title={copy('work')} action={{ label: copy('settings'), href: '/plugins/' + group.slug }}>
      <div className="flex flex-wrap gap-2">
        {report.data.map(item => (
          <button key={item.slug} aria-pressed={item === group}
            onClick={() => { select(item.slug); save.reset() }} disabled={save.isPending}
            className={'rounded-xl px-3 py-2 text-sm ' + (item === group ? 'bg-blue-50 text-blue-700' : 'bg-slate-50 text-slate-600')}>
            {item.label} · {item.counts.completed}
          </button>
        ))}
      </div>
      <div className="mt-3 rounded-xl bg-slate-50 px-4 pb-3 pt-1" key={'progress-' + group.slug}>
        <Goal storageKey={'growth:' + user + ':jobs:' + group.slug} value={group.counts.completed} name={group.label} />
        {group.channels && <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-600">
          <span>{copy('reported')} {group.counts.reported ?? 0}</span>
          <span>{copy('assets')} {group.counts.assets}</span>
          {group.channels.map(row => <span key={row.platform}>{row.platform} · {row.total}</span>)}
        </div>}
      </div>
      <div key={group.slug} className="mt-4 grid gap-5 xl:grid-cols-[minmax(260px,1fr)_2fr]">
        <form onSubmit={submit} className="space-y-3 text-sm">
          {group.fields.map(field => field.multiple && field.options ? (
            <fieldset key={field.key}>
              <legend className="mb-2 text-slate-600">{field.label}</legend>
              <div className="grid grid-cols-2 gap-2">
                {field.options.map(value => <label key={value} className="flex items-center gap-2">
                  <input name={field.key} type="checkbox" value={value} />{value}
                </label>)}
              </div>
            </fieldset>
          ) : (
            <label className="block text-slate-600" key={field.key}>
              {field.label}
              {field.options
                ? <select className="block w-full rounded-lg border bg-white p-2" name={field.key} required>
                    <option value="">—</option>
                    {field.options.map(value => <option key={value} value={value}>{value}</option>)}
                  </select>
                : field.key === 'text'
                  ? <textarea className="block w-full rounded-lg border p-2" name={field.key} required={!field.optional} maxLength={field.max} />
                  : <Input name={field.key} required={!field.optional} type={field.key === 'email' ? 'email' : 'text'} maxLength={field.max} />}
            </label>
          ))}
          <label className="block">{copy('due')}<Input type="datetime-local" name="due" required /></label>
          {group.daily && <label className="block"><input type="checkbox" name="daily" /> {copy('daily')}</label>}
          <label className="block text-xs text-slate-600"><input type="checkbox" required /> {copy('approve')}</label>
          <Button disabled={save.isPending}>{copy('schedule')}</Button>
          {save.isError && <p role="alert" className="text-red-600">{copy('jobError')}</p>}
          {save.isSuccess && <p role="status" className="text-green-700">{copy('saved')}</p>}
        </form>
        <div className="min-w-0">
          <div className="flex flex-wrap justify-between gap-3 text-sm">
            <strong>{copy('history')}</strong>
            <button className="text-blue-600" onClick={() => void report.refetch()}>{copy('refresh')}</button>
          </div>
          {group.counts.mentions != null && <p className="my-2 text-sm">
            {copy('mentions')} {group.counts.mentions}/{group.counts.completed} · {copy('citations')} {group.counts.citations}/{group.counts.completed}
          </p>}
          {browser.isError && <p role="alert" className="text-amber-700">{copy('review')}</p>}
          <div className="mt-2 max-h-96 divide-y overflow-auto">
            {!group.jobs.length && <p className="text-sm text-slate-500">{copy('noJobs')}</p>}
            {group.jobs.map(job => (
              <div className="py-3 text-sm" key={job.id}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs text-slate-500">{new Date(job.due).toLocaleString(locale)}</span>
                  <span className={job.state === 'done' ? 'text-green-600' : 'text-slate-600'}>{copy(job.state === 'done' ? 'completedJob' : job.state)}</span>
                  {job.state === 'queued' && <button disabled={save.isPending} className="text-blue-600"
                    onClick={() => save.mutate({ slug: group.slug, id: job.id })}>{copy('cancel')}</button>}
                </div>
                <p className="break-words font-medium">{Object.values(job.input).slice(0, 2).join(' · ')}</p>
                <p className="break-words text-slate-600">{job.summary}</p>
                {job.receipt && <p className="break-all text-xs text-slate-500">{copy('receipt')} {job.receipt}</p>}
                {job.state === 'manual' && adapter?.available(job.input) &&
                  <Button type="button" disabled={browser.isPending} className="mr-3" onClick={() => {
                    if (window.confirm(copy('confirmBrowser') + ' ' + job.input.platform + ' · ' + job.input.title))
                      browser.mutate({ slug: group.slug, id: job.id })
                  }}>{copy('publishBrowser')}</Button>}
                {job.state === 'manual' && job.input.video?.startsWith('https://') &&
                  <Link className="text-blue-600" target="_blank" rel="noreferrer" href={job.input.video}>{copy('asset')}</Link>}
              </div>
            ))}
          </div>
        </div>
      </div>
    </SectionCard>
  )
}
