'use client'

import { useState } from 'react'
import { useLocale, useT } from 'shared/src/i18n/react'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { resolveApiErrorMessage } from '@/lib/error-utils'
import { coreProductActions, type CoreProductFilter, type ProductBulkAction, type ProductBulkResult, type ProductSelection } from '@/lib/api/core-products'
import { BulkDeleteDialog } from './BulkDeleteDialog'
import { BulkPriceEditDialog } from './BulkPriceEditDialog'

export function CoreProductActions({ filter, selection, count, total, categories, selectAll, clear, refresh }: {
  filter: CoreProductFilter
  selection: ProductSelection
  count: number
  total: number
  categories: { id: string; name: string }[]
  selectAll: () => void
  clear: () => void
  refresh: () => Promise<unknown>
}) {
  const t = useT(), locale = useLocale()
  const c = (key: string, values?: Record<string, string | number>) => t('merchant.catalog.' + key, values)
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const [message, setMessage] = useState('')
  const [deletion, setDeletion] = useState<{ result: ProductBulkResult; selection: ProductSelection } | null>(null)
  const [price, setPrice] = useState<ProductSelection | null>(null)
  const report = (processed: number, skipped: number) => setMessage(c('bulkResult', { processed, skipped }))

  async function run(action: () => Promise<void>) {
    setPending(true)
    setFailure('')
    setMessage('')
    try { await action() }
    catch (error) { setFailure(resolveApiErrorMessage(error, t)) }
    finally { setPending(false) }
  }

  function apply(action: ProductBulkAction, selected = selection, categoryId?: string | null) {
    return run(async () => {
      const result = await coreProductActions.bulk(action, selected, action === 'setCategory' ? { categoryId } : {})
      report(result.processed, result.skippedCount)
      setDeletion(null)
      clear()
      await refresh()
    })
  }

  function exportCsv(selected: ProductSelection) {
    return run(async () => {
      const result = await coreProductActions.export(selected, locale)
      const url = URL.createObjectURL(result.blob)
      const link = document.createElement('a')
      link.href = url
      link.download = result.filename || 'products.csv'
      document.body.append(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      if (Number.isFinite(result.count) && Number.isFinite(result.skipped)) report(result.count, result.skipped)
    })
  }

  return <div className="flex flex-wrap items-center gap-2">
    <Button variant="outline" disabled={pending} onClick={() => void exportCsv({ mode: 'filter', filter })}>{c('export')}</Button>
    {count > 0 && <>
      <span>{c('selected', { count })}</span>
      {selection.mode === 'ids' && total > count && <Button variant="outline" disabled={pending} onClick={selectAll}>{c('selectAll', { count: total })}</Button>}
      <Button variant="outline" disabled={pending} onClick={clear}>{c('cancelSelection')}</Button>
      <Button variant="outline" disabled={pending} onClick={() => void apply('activate')}>{c('activate')}</Button>
      <Button variant="outline" disabled={pending} onClick={() => void apply('deactivate')}>{c('deactivate')}</Button>
      <Select value="" disabled={pending} onValueChange={value => void apply('setCategory', selection, value === 'none' ? null : value)}>
        <SelectTrigger className="w-auto"><SelectValue placeholder={c('changeCategory')} /></SelectTrigger>
        <SelectContent>
          <SelectItem value="none">{c('uncategorized')}</SelectItem>
          {categories.map(category => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
        </SelectContent>
      </Select>
      <Button variant="outline" disabled={pending} onClick={() => setPrice(selection)}>{t('merchant.bulkActions.price.editPrices')}</Button>
      <Button variant="outline" disabled={pending} onClick={() => void exportCsv(selection)}>{c('export')}</Button>
      <Button variant="destructive" disabled={pending} onClick={() => void run(async () => {
        setDeletion({ selection, result: await coreProductActions.bulk('delete', selection, { dryRun: true }) })
      })}>{c('delete')}</Button>
    </>}
    {failure && !deletion && <p role="alert">{failure}</p>}
    {message && <p role="status">{message}</p>}
    <BulkDeleteDialog result={deletion?.result ?? null} pending={pending} error={failure} onCancel={() => { setDeletion(null); setFailure('') }} onConfirm={() => { if (deletion) void apply('delete', deletion.selection) }} />
    {price && <BulkPriceEditDialog selection={price} onClose={() => setPrice(null)} onApplied={result => { report(result.processed, result.skippedCount); clear(); void refresh() }} />}
  </div>
}
