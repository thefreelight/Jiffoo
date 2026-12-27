/**
 * Dashboard Page for Tenant Application
 *
 * Overview: welcome banner, four figures for the last thirty days with the
 * change against the thirty days before, the sales trend, orders by status,
 * the newest orders, the best sellers, system status and quick actions.
 *
 * Every number on the page is worked out by the core from the store's own
 * data. Nothing stands in for a missing figure: such a place shows "—" or
 * says that there is nothing there yet.
 *
 * The sales figures count sales alone. An order an administrator marked a
 * gift or a test is left out of them, and the revenue card says so under its
 * figure, with what those orders were paid; the newest orders wear their mark.
 */

'use client'

import { useMemo, useState } from 'react'
import { AlertTriangle, ClipboardList, ShoppingBag, Users } from 'lucide-react'
import { WelcomeBanner } from '@/components/dashboard/overview/welcome-banner'
import { OverviewStatCard } from '@/components/dashboard/overview/stat-cards'
import { SalesTrendCard } from '@/components/dashboard/overview/sales-trend-card'
import { OrdersByStatusCard } from '@/components/dashboard/overview/orders-by-status-card'
import { RecentOrdersCard, type RecentOrderRow } from '@/components/dashboard/overview/recent-orders-card'
import { TopProductsCard, type TopProductRow } from '@/components/dashboard/overview/top-products-card'
import { SystemStatusCard } from '@/components/dashboard/overview/system-status-card'
import { GrowthJobs } from '@/components/dashboard/overview/growth-jobs'
import { GrowthPanel } from '@/components/dashboard/overview/growth-panel'
import { TrafficOverviewCard } from '@/components/dashboard/overview/traffic-overview-card'
import { QuickActionsCard } from '@/components/dashboard/overview/quick-actions-card'
import { PlatformOffersCards } from '@/components/dashboard/PlatformOffersCards'
import { formatCurrency } from '@/lib/utils'
import { useAdminDashboard, useProductStats, useHealthSummary } from '@/lib/hooks/use-api'
import { useT, useLocale } from 'shared/src/i18n/react'
import { LoadingState } from '@/components/ui/state-components'
import { overviewFigures, percentChange, sparkline } from '@/lib/dashboard-analytics'
import { orderKindOf } from '@/lib/order-kind'
import { DashboardRangePicker, DEFAULT_RANGE, toRangeQuery, customRangeComplete, type DashboardRangeSelection } from '@/components/dashboard/overview/dashboard-range-picker'
import { formatRelativeTime } from '@/lib/support-inbox'

/** What the dashboard reads off a recent order; the payload is the order as the core stores it. */
interface RecentOrder {
  id?: unknown
  status?: unknown
  totalAmount?: unknown
  currency?: unknown
  createdAt?: unknown
  itemsCount?: unknown
  items?: Array<{ productName?: unknown }> | null
  customer?: { username?: unknown; email?: unknown } | null
  kind?: unknown
}

const text = (value: unknown): string => (typeof value === 'string' && value ? value : '')

/** Shown where the core reports no figure. */
const NONE = '—'

export default function DashboardPage() {
  const t = useT()
  const locale = useLocale()

  // Helper function for translations with fallback
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback
    const translated = t(key)
    return translated === key ? fallback : translated
  }

  // The period every figure is read over. An unfinished custom range keeps the last finished one on screen.
  const [selection, setSelection] = useState<DashboardRangeSelection>(DEFAULT_RANGE)
  const [applied, setApplied] = useState<DashboardRangeSelection>(DEFAULT_RANGE)
  const changeRange = (next: DashboardRangeSelection) => {
    setSelection(next)
    // A tab applies at once; a custom range once both of its ends are given.
    if (next.kind === 'tab' || customRangeComplete(next)) setApplied(next)
  }
  const { data, isLoading, error, refetch } = useAdminDashboard(toRangeQuery(applied))
  const { data: productStats } = useProductStats()
  const { data: healthSummary } = useHealthSummary()

  const series = data?.series ?? []
  const currency = data?.period?.currency ?? data?.metrics?.currency
  const figures = overviewFigures(data, productStats?.metrics?.lowStockProducts)
  // The cards speak of the days they were read over: the tab's length, or the two dates.
  const days = data?.range?.days ?? (applied.kind === 'tab' ? applied.days : undefined)
  const shown = data?.range
  const periodName = shown?.kind === 'custom'
    ? getText('merchant.dashboard.overview.rangeCustomNamed', '{from} 至 {to}').replace('{from}', shown.from).replace('{to}', shown.to)
    : days
      ? getText('merchant.dashboard.overview.rangeDaysNamed', '近 {days} 天').replace('{days}', String(days))
      : null
  const comparisonLabel = periodName
    ? getText('merchant.dashboard.overview.vsPreviousPeriod', '较上期同期')
    : getText('merchant.dashboard.overview.vsLastMonth', '较上月同期')
  // A period is labelled as one; a core's running totals keep their plainer names. Where the core
  // splits what was paid by kind, the revenue card is named for what it counts — the sales —
  // because the gifts and the tests an administrator marked are left out of it.
  const byKind = figures.marked !== undefined
  const cardLabels = figures.periodBased
    ? periodName
      ? {
          revenue: (byKind
            ? getText('merchant.dashboard.overview.effectiveSalesInPeriod', '{period}有效销售额')
            : getText('merchant.dashboard.overview.salesInPeriod', '{period}销售额')).replace('{period}', periodName),
          orders: getText('merchant.dashboard.overview.ordersInPeriod', '{period}订单').replace('{period}', periodName),
          newCustomers: getText('merchant.dashboard.overview.newCustomersInPeriod', '{period}新顾客').replace('{period}', periodName),
        }
      : {
          revenue: byKind
            ? getText('merchant.dashboard.overview.effectiveSalesLast30d', '近 30 天有效销售额')
            : getText('merchant.dashboard.overview.salesLast30d', '近 30 天销售额'),
          orders: getText('merchant.dashboard.overview.ordersLast30d', '近 30 天订单'),
          newCustomers: getText('merchant.dashboard.overview.newCustomersLast30d', '近 30 天新顾客'),
        }
    : {
        revenue: getText('merchant.dashboard.overview.totalSales', '总销售额'),
        orders: getText('merchant.dashboard.overview.ordersCount', '订单数'),
        newCustomers: getText('merchant.dashboard.overview.newCustomers', '新顾客'),
      }

  // What the revenue card leaves out, said under the figure: the gifts and the tests of what the
  // card shows and what they were paid — or that there are none. Nothing on a core that does not
  // split by kind. A kind is said whole, on a line of its own, so a line is never cut inside one.
  const markedLine = (kind: 'gift' | 'test') => {
    const ofKind = figures.marked?.[kind]
    if (!ofKind || !figures.marked || ofKind.orders <= 0) return null
    const line = kind === 'gift'
      ? getText('merchant.dashboard.overview.markedGiftLine', '赠送 {amount}（{count} 单）')
      : getText('merchant.dashboard.overview.markedTestLine', '测试 {amount}（{count} 单）')
    return line.replace('{amount}', formatCurrency(ofKind.revenue, figures.marked.currency)).replace('{count}', String(ofKind.orders))
  }
  const markedLines = [markedLine('gift'), markedLine('test')].filter((line): line is string => line !== null)
  const revenueNote = !figures.marked
    ? undefined
    : markedLines.length === 0
      ? getText('merchant.dashboard.overview.effectiveSalesNone', '本期没有赠送或测试订单')
      : (
        <>
          <span className="mr-1">{getText('merchant.dashboard.overview.effectiveSalesNote', '不含：')}</span>
          {markedLines.map((line, index) => (
            <span key={line} className="whitespace-nowrap">
              {index > 0 ? <br /> : null}
              {line}
            </span>
          ))}
        </>
      )

  const recentOrderRows = useMemo<RecentOrderRow[]>(() => {
    return (data?.recentOrders ?? []).slice(0, 5).map((entry) => {
      const order = entry as unknown as RecentOrder
      const items = Array.isArray(order.items) ? order.items : []
      const product = text(items.map((item) => item?.productName).find(Boolean))
      const placed = text(order.createdAt)
      return {
        id: text(order.id),
        code: `#${text(order.id).slice(0, 8)}`,
        customer: text(order.customer?.username) || text(order.customer?.email) || '--',
        product: product || '--',
        extraItems: Math.max((items.length || Number(order.itemsCount) || 1) - (product ? 1 : 0), 0),
        amount: Number(order.totalAmount ?? 0),
        currency: text(order.currency) || currency || 'USD',
        status: text(order.status),
        time: placed ? formatRelativeTime(placed, locale) : '',
        kind: orderKindOf(order) ?? undefined,
      }
    })
  }, [data, currency, locale])

  const topProductRows: TopProductRow[] = (data?.topProducts ?? []).map((product) => ({
    name: product.name,
    sold: product.sold,
    trend: percentChange(product.sold, product.previousSold),
  }))

  // Hooks and the figures they feed come before any early return, so their order never changes between renders.
  if (isLoading) {
    return (
      <LoadingState
        type="spinner"
        message={getText('merchant.dashboard.loading', 'Loading dashboard...')}
        fullPage
      />
    )
  }

  if (error) {
    // The page stays usable: every figure simply reads as unknown until the next attempt.
    console.error('[dashboard] overview data unavailable:', error)
  }

  const status = healthSummary?.status

  return (
    <div className="w-full min-h-screen bg-[#f5f7fb]">
      <div className="mx-auto w-full max-w-[1600px] space-y-5 px-4 py-5 sm:px-6">
        <WelcomeBanner />
        <GrowthPanel />
        <GrowthJobs />

        {error ? (
          <div
            data-testid="dashboard-error"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-100 bg-amber-50 px-5 py-3 text-sm text-amber-800"
          >
            <span>{getText('merchant.dashboard.overview.loadFailed', '概览数据取不到，下面的数字暂不可用')}</span>
            <button
              type="button"
              onClick={() => void refetch()}
              className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-amber-700 shadow-sm transition-colors hover:bg-amber-100"
            >
              {getText('merchant.dashboard.overview.retry', '重试')}
            </button>
          </div>
        ) : null}

        <DashboardRangePicker selection={selection} onChange={changeRange} />

        {/* Stat cards: the chosen period against the same number of days before */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <OverviewStatCard
            testId="stat-revenue"
            label={cardLabels.revenue}
            value={figures.revenue ? formatCurrency(figures.revenue.value, figures.revenue.currency) : NONE}
            change={figures.revenue?.change ?? null}
            comparisonLabel={comparisonLabel}
            icon={ShoppingBag}
            tone="blue"
            note={revenueNote}
            sparkline={sparkline(series, 'revenue', days ?? 30)}
            sparkGradientId="sparkBlue"
          />
          <OverviewStatCard
            testId="stat-orders"
            label={cardLabels.orders}
            value={figures.orders ? figures.orders.value.toLocaleString() : NONE}
            change={figures.orders?.change ?? null}
            comparisonLabel={comparisonLabel}
            icon={ClipboardList}
            tone="green"
            sparkline={sparkline(series, 'orders', days ?? 30)}
            sparkGradientId="sparkGreen"
          />
          <OverviewStatCard
            testId="stat-customers"
            label={cardLabels.newCustomers}
            value={figures.newCustomers ? figures.newCustomers.value.toLocaleString() : NONE}
            change={figures.newCustomers?.change ?? null}
            comparisonLabel={comparisonLabel}
            icon={Users}
            tone="purple"
            sparkGradientId="sparkPurple"
          />
          <OverviewStatCard
            testId="stat-low-stock"
            label={getText('merchant.dashboard.overview.lowStockProducts', '低库存商品')}
            value={figures.lowStock ? figures.lowStock.value.toLocaleString() : NONE}
            change={figures.lowStock?.change ?? null}
            comparisonLabel={comparisonLabel}
            icon={AlertTriangle}
            tone="orange"
            sparkGradientId="sparkOrange"
          />
        </div>

        {/* Trend + orders by status */}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <div className="xl:col-span-2">
            <SalesTrendCard series={series} currency={currency} range={applied} />
          </div>
          <div className="flex flex-col gap-4">
            <OrdersByStatusCard byStatus={data?.ordersByStatus} />
            {/* Draws itself only while the Traffic Analytics plugin is counting. */}
            <TrafficOverviewCard />
          </div>
        </div>

        {/* Orders / products / status column */}
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          <div className="xl:col-span-5">
            <RecentOrdersCard rows={recentOrderRows} />
          </div>
          <div className="xl:col-span-4">
            <TopProductsCard rows={topProductRows} />
          </div>
          <div className="flex flex-col gap-4 xl:col-span-3">
            <SystemStatusCard status={status} />
            <QuickActionsCard />
          </div>
        </div>

        {/* Platform Offers (rendered only when offers exist) */}
        <PlatformOffersCards />
      </div>
    </div>
  )
}
