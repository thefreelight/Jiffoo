'use client'

import { useEffect, useState } from 'react'
import { Loader2, MapPin, Package, RefreshCw, Truck } from 'lucide-react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ordersApi, shipFormApi, unwrapApiResponse } from '@/lib/api'

interface TrackingEvent {
  time: string
  context: string
  location?: string
}

interface PackageTrackingView {
  id: string
  carrierName: string
  trackingNumber: string
  stageLabel: string
  shippedAt?: string | null
  events: TrackingEvent[]
  error?: string | null
}

interface OrderTrackingDialogProps {
  order: any | null
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function OrderTrackingDialog({ order, open, onOpenChange }: OrderTrackingDialogProps) {
  const [loading, setLoading] = useState(false)
  const [packages, setPackages] = useState<PackageTrackingView[]>([])
  const [error, setError] = useState<string | null>(null)

  const loadTracking = async () => {
    if (!order?.id) return
    setLoading(true)
    setError(null)
    try {
      const results: PackageTrackingView[] = []
      const seenTracking = new Set<string>()

      // 1. Try shipping plugin shipments (has live Yunyang/Kuaidi100 tracking events)
      try {
        const listRes = await shipFormApi.listShipments()
        const listData = unwrapApiResponse<any>(listRes)
        const items = Array.isArray(listData?.items) ? listData.items : []
        const matched = items.filter((item: any) => item.orderId === order.id)

        for (const item of matched) {
          let events: TrackingEvent[] = Array.isArray(item.trackingEvents) ? item.trackingEvents : []
          let stageLabel: string = item.logisticsStageLabel || item.state || '已发货'
          let trackError: string | null = null
          try {
            const trackRes = await shipFormApi.trackShipment(item.id)
            const trackData = unwrapApiResponse<any>(trackRes)
            if (Array.isArray(trackData?.events)) events = trackData.events
            if (Array.isArray(trackData?.trackingEvents)) events = trackData.trackingEvents
            if (trackData?.logisticsStageLabel) stageLabel = trackData.logisticsStageLabel
          } catch (err) {
            trackError = err instanceof Error ? err.message : null
          }
          if (item.trackingNumber) seenTracking.add(String(item.trackingNumber))
          results.push({
            id: item.id,
            carrierName: item.carrierName || item.carrierCode || '快递',
            trackingNumber: item.trackingNumber || '—',
            stageLabel,
            shippedAt: item.createdAt || null,
            events,
            error: trackError,
          })
        }
      } catch {
        // Shipping plugin may be disabled or unavailable; fall through to order detail shipments
      }

      // 2. Also include any manual shipments recorded directly on the order
      try {
        const detailRes = await ordersApi.getOrder(order.id)
        const detail = unwrapApiResponse<any>(detailRes)
        const orderShipments = Array.isArray(detail?.shipments) ? detail.shipments : []
        for (const s of orderShipments) {
          const tn = s?.trackingNumber ? String(s.trackingNumber) : ''
          if (tn && seenTracking.has(tn)) continue
          results.push({
            id: s.id || `manual_${tn}`,
            carrierName: s.carrier || '物流承运商',
            trackingNumber: tn || '—',
            stageLabel: s.status || '已发货',
            shippedAt: s.shippedAt || null,
            events: [],
          })
        }
      } catch {
        // ignore fallback error if we already have plugin shipments
      }

      setPackages(results)
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载物流轨迹失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (open && order?.id) {
      void loadTracking()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, order?.id])

  const orderNo = order?.orderNumber || order?.id || ''

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[82vh] overflow-y-auto sm:max-w-[560px]">
        <DialogHeader>
          <div className="flex items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2 text-base">
              <Truck className="h-4 w-4 text-indigo-600" />
              物流轨迹
            </DialogTitle>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={loading}
              onClick={() => void loadTracking()}
            >
              <RefreshCw className={`mr-1 h-3 w-3 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </Button>
          </div>
          <DialogDescription className="font-mono text-xs">
            订单号：{orderNo}
          </DialogDescription>
        </DialogHeader>

        {loading && packages.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-10 text-sm text-slate-500">
            <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
            正在查询最新物流轨迹...
          </div>
        ) : error ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-700">
            {error}
          </div>
        ) : packages.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-slate-500">
            <Package className="h-8 w-8 text-slate-300" />
            <p className="text-sm font-medium text-slate-700">暂未查询到物流包裹记录</p>
            <p className="text-xs text-slate-400">如果刚刚发货，快递公司可能尚未录入揽收轨迹，请稍后刷新。</p>
          </div>
        ) : (
          <div className="space-y-4">
            {packages.map((pkg, idx) => (
              <div key={pkg.id} className="rounded-xl border border-slate-200/80 bg-slate-50/40 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 pb-2.5">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      {packages.length > 1 ? (
                        <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                          包裹 {idx + 1}
                        </span>
                      ) : null}
                      <span className="text-sm font-semibold text-slate-900">{pkg.carrierName}</span>
                    </div>
                    <p className="font-mono text-xs text-slate-600">{pkg.trackingNumber}</p>
                  </div>
                  <span className="rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700">
                    {pkg.stageLabel}
                  </span>
                </div>

                {pkg.events.length > 0 ? (
                  <ol className="space-y-3 pl-1">
                    {pkg.events.map((ev, evIdx) => (
                      <li key={`${ev.time}_${evIdx}`} className="relative flex gap-3 text-xs">
                        <span className="mt-1 flex flex-col items-center">
                          <span className={`h-2 w-2 rounded-full ${evIdx === 0 ? 'bg-indigo-600' : 'bg-slate-300'}`} />
                          {evIdx < pkg.events.length - 1 ? <span className="mt-1 w-px flex-1 bg-slate-200" /> : null}
                        </span>
                        <div className="min-w-0 flex-1 space-y-0.5 pb-1">
                          <p className={evIdx === 0 ? 'font-medium text-slate-900' : 'text-slate-600'}>
                            {ev.context}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                            <span>{ev.time}</span>
                            {ev.location ? (
                              <span className="inline-flex items-center gap-0.5">
                                <MapPin className="h-3 w-3" />
                                {ev.location}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-xs text-slate-400">
                    {pkg.error ? `轨迹查询提示：${pkg.error}` : '暂无物流轨迹节点，快递揽收后会自动更新。'}
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
