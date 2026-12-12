import { RefreshCw, Signal } from 'lucide-react'
import { Card } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import { useT } from 'shared/src/i18n/react'
import { useCustomerEsims } from '@/lib/hooks/use-api'
import type { EsimQuotaState } from '@/lib/api'
import { esimQuotaOf, formatMb, type EsimQuotaView } from '@/lib/esim-quota'

type Word = (key: string, fallback: string) => string

const STATE_KEYS: Record<EsimQuotaState, string> = {
  NOT_ACTIVATED: 'esimStateNotActivated',
  ACTIVE: 'esimStateActive',
  EXHAUSTED: 'esimStateExhausted',
  EXPIRED: 'esimStateExpired',
}

const STATE_CLASSES: Record<EsimQuotaState, string> = {
  NOT_ACTIVATED: 'bg-gray-100 text-gray-500',
  ACTIVE: 'bg-emerald-50 text-emerald-600',
  EXHAUSTED: 'bg-amber-50 text-amber-700',
  EXPIRED: 'bg-red-50 text-red-500',
}

const BAR_CLASSES: Record<EsimQuotaState, string> = {
  NOT_ACTIVATED: 'bg-gray-300',
  ACTIVE: 'bg-blue-500',
  EXHAUSTED: 'bg-amber-500',
  EXPIRED: 'bg-red-400',
}

function moment(value: string | number): string {
  return new Date(value).toLocaleString()
}

/** How much of the plan is used, as a bar and in figures. */
function QuotaLine({ quota, word }: { quota: EsimQuotaView; word: Word }) {
  if (quota.totalMb === null || quota.usedMb === null) {
    return <p className="text-xs text-gray-400">{word('esimNoQuota', 'The platform gives no quota figure for this eSIM')}</p>
  }
  return (
    <div className="space-y-1.5">
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-gray-100" aria-hidden>
        <div
          className={cn('h-full rounded-full transition-[width]', quota.state ? BAR_CLASSES[quota.state] : 'bg-gray-400')}
          style={{ width: `${Math.round((quota.usedShare ?? 0) * 100)}%` }}
        />
      </div>
      <p className="text-[11px] text-gray-500">
        {word('esimUsed', 'Used')} <span className="font-bold text-gray-900">{formatMb(quota.usedMb)}</span>
        {' '}{word('esimOf', 'of')} <span className="font-bold text-gray-900">{formatMb(quota.totalMb)}</span>
        {quota.remainingMb !== null ? (
          <>
            {' · '}{word('esimRemaining', 'Left')} <span className="font-bold text-gray-900">{formatMb(quota.remainingMb)}</span>
          </>
        ) : null}
      </p>
    </div>
  )
}

/** The eSIMs a customer holds, each with the plan in use on it and how much
 *  of that is left, as the eSIM platform reports them now. Shown only while
 *  the store sells eSIMs and the customer holds one. A platform that cannot
 *  be read is said so: it is never shown as a customer without eSIMs. */
export function CustomerEsims({ userId }: { userId: string }) {
  const t = useT()
  const esims = useCustomerEsims(userId)
  const failed = esims.isError
  const items = esims.data ?? []

  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback
    const translated = t(key)
    return translated === key ? fallback : translated
  }
  const word: Word = (key, fallback) => getText(`merchant.customers.detail.${key}`, fallback)

  const header = (
    <div className="p-8 border-b border-gray-50 bg-gray-50/20">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <Signal className="w-4 h-4 text-blue-600" />
          <h3 className="text-xs font-bold text-gray-900 uppercase tracking-widest">{word('esims', 'ESIMS')}</h3>
        </div>
        {!failed && esims.dataUpdatedAt ? (
          <span className="text-[10px] font-medium text-gray-400 tracking-tight">
            {word('esimReadAt', 'Read at')} {moment(esims.dataUpdatedAt)}
          </span>
        ) : null}
      </div>
      <p className="mt-2 text-[10px] font-medium text-gray-400 tracking-tight">
        {word('esimsDesc', 'The eSIMs of this customer as the eSIM platform holds them: the plan in use on each, how much of it is left and when it runs out.')}
      </p>
    </div>
  )

  // No answer yet, or a store without the eSIM platform: nothing to draw.
  if (!failed && !esims.data) return null

  if (failed) {
    return (
      <Card className="bg-white rounded-3xl border-gray-100 shadow-sm border overflow-hidden" data-testid="customer-esims">
        {header}
        <div className="p-6 px-4 sm:px-10 flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-gray-500">{word('esimUnreadable', 'The eSIMs could not be read just now')}</p>
          <button
            type="button"
            onClick={() => void esims.refetch()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 text-xs font-semibold text-gray-600 transition-colors hover:bg-gray-50"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', esims.isFetching && 'animate-spin')} />
            {word('esimRetry', 'Try again')}
          </button>
        </div>
      </Card>
    )
  }

  return (
    <Card className="bg-white rounded-3xl border-gray-100 shadow-sm border overflow-hidden" data-testid="customer-esims">
      {header}
      <div className="divide-y divide-gray-50">
        {items.length === 0 ? (
          <div className="p-6 px-4 sm:px-10 text-[10px] font-bold text-gray-400 uppercase tracking-widest">
            {word('esimNoEsims', 'This customer holds no eSIM yet')}
          </div>
        ) : items.map((esim) => {
          const quota = esimQuotaOf(esim)
          return (
            <div key={esim.iccid} className="p-6 px-4 sm:px-10 space-y-3" data-testid={`customer-esim-${esim.iccid}`}>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="text-xs font-bold text-gray-900">{esim.label?.trim() || esim.currentPackage || '—'}</span>
                {quota.state ? (
                  <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-widest', STATE_CLASSES[quota.state])}>
                    {word(STATE_KEYS[quota.state], quota.state)}
                  </span>
                ) : null}
                <span className="font-mono text-[11px] text-gray-400">ICCID {esim.iccid}</span>
                {esim.sourceOrderNo ? <span className="text-[10px] text-gray-400">{esim.sourceOrderNo}</span> : null}
              </div>
              <QuotaLine quota={quota} word={word} />
              <p className="text-[11px] text-gray-400">
                {quota.expiresAt
                  ? <>{word('esimExpires', 'Expires')} <span className="text-gray-600">{moment(quota.expiresAt)}</span></>
                  : word('esimNotStarted', 'Starts counting at first use')}
              </p>
            </div>
          )
        })}
      </div>
      <div className="px-4 py-3 border-t border-gray-50 sm:px-10">
        <button
          type="button"
          onClick={() => void esims.refetch()}
          data-testid="customer-esims-refresh"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 text-xs font-semibold text-gray-600 transition-colors hover:bg-gray-50"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', esims.isFetching && 'animate-spin')} />
          {word('esimRefresh', 'Refresh')}
        </button>
      </div>
    </Card>
  )
}
