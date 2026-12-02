/**
 * Orders list page — reference design layout: gradient hero, five stat
 * cards, toolbar (search / date range / status / export), order table with
 * status pills and item thumbnails, pagination.
 */

'use client'

import { useState } from 'react'
import Link from 'next/link'
import { CalendarDays, ChevronDown, Download, Eye, MoreHorizontal, Search, ClipboardList, Wallet, PackageCheck, CheckCircle2, XCircle, Truck, RefreshCw, Zap } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useT, useLocale } from 'shared/src/i18n/react'
import { PageShell } from '@/components/layout/page-shell'
import { useDemoInstance } from '@/hooks/use-demo-instance'
import { listFigure, sampleChange } from '@/lib/list-figures'
import { SampleDataNotice } from '@/components/list/sample-data-notice'
import { ShipOrderDialog } from '@/components/orders/ShipOrderDialog'
import { PageHero, MiniStatCard, TablePagination, SortableTh } from '@/components/list/list-kit'
import { useOrders, useAdminDashboard, useRedeliverEsim, type Order } from '@/lib/hooks/use-api'
import { formatCurrency, cn } from '@/lib/utils'

interface DemoRow {
  code: string
  customer: string
  amount: number
  status: string
  createdAt: string
}

const DEMO_ROWS: DemoRow[] = [
  { code: '#1008', customer: '张三', amount: 129, status: 'COMPLETED', createdAt: '2024/09/14 14:23' },
  { code: '#1007', customer: '李四', amount: 89, status: 'PROCESSING', createdAt: '2024/09/14 13:36' },
  { code: '#1006', customer: '王五', amount: 59, status: 'COMPLETED', createdAt: '2024/09/14 13:20' },
  { code: '#1005', customer: '赵六', amount: 199, status: 'PAID', createdAt: '2024/09/13 18:45' },
  { code: '#1004', customer: '陈七', amount: 39, status: 'CANCELLED', createdAt: '2024/09/13 16:12' },
  { code: '#1003', customer: '周八', amount: 299, status: 'COMPLETED', createdAt: '2024/09/13 14:30' },
]

// Deterministic chip art for the first two real order items (initials of
// the product name; the badge "+N" covers the rest).
const ITEM_ART = [
  'from-amber-500 to-amber-700',
  'from-sky-500 to-sky-700',
  'from-emerald-500 to-emerald-700',
  'from-violet-500 to-violet-700',
]

function orderIndexSeed(order: { id?: unknown }): number {
  const id = typeof order.id === 'string' ? order.id : ''
  return id ? id.charCodeAt(id.length - 1) % ITEM_ART.length : 0
}

// Only paid-but-unshipped orders show the row-level ship button.
function shipEligible(status: string): boolean {
  const normalized = String(status).toUpperCase()
  return normalized === 'PAID' || normalized === 'PROCESSING'
}

// eSIM orders self-provision through the BOSS hook on payment — no manual
// ship action. The chip mirrors native_boss_order_lines state so operators
// can see automation health at a glance and re-drive failures.
function esimMeta(order: Order): { label: string; className: string } {
  const f = order.esimFulfillment
  const upstream = String(f?.upstreamStatus || '').toUpperCase()
  const line = String(f?.status || '').toLowerCase()
  if (f?.error || line === 'failed' || upstream === 'FAILED') {
    return { label: '自动发货失败', className: 'bg-red-50 text-red-600' }
  }
  if (line === 'unverified') return { label: '待人工核验', className: 'bg-amber-50 text-amber-700' }
  if (line === 'completed' || upstream === 'DONE') return { label: '自动发货成功', className: 'bg-emerald-50 text-emerald-600' }
  if (line === 'created') return { label: '自动发货中', className: 'bg-blue-50 text-blue-600' }
  return { label: '待自动发货', className: 'bg-orange-50 text-orange-600' }
}

function esimRedeliverable(order: Order): boolean {
  const meta = esimMeta(order)
  return meta.label !== '自动发货成功'
}

// What the operator calls an order: its formal number when it has one. The
// internal id is shown only for an order that has not been given a number
// yet (it gets one the next time it is read).
function orderLabel(order: Partial<Order>): string {
  const number = typeof order.orderNumber === 'string' ? order.orderNumber.trim() : ''
  if (number) return number
  return `#${String(order.id ?? '').replace(/^#/, '').slice(0, 8)}`
}

// Manual fulfilment is open to any order that has not been cancelled and has
// not already gone out — paid or not. The administrator decides.
function fulfillEligible(order: Order): boolean {
  const status = String(order.status || '').toUpperCase()
  return status !== 'CANCELLED' && status !== 'SHIPPED' && status !== 'DELIVERED' && status !== 'COMPLETED'
}

function itemInitial(name: unknown): string {
  if (typeof name !== 'string' || !name.trim()) return '?'
  const cleaned = name.replace(/\[[^\]]*\]\s*/g, '').trim()
  return (cleaned || name).charAt(0).toUpperCase()
}

function statusMeta(status: string, getText: (key: string, fallback: string) => string) {
  const normalized = String(status).toUpperCase()
  if (normalized === 'COMPLETED' || normalized === 'DELIVERED') {
    return { label: getText('merchant.pages.statCompleted', '已完成'), className: 'bg-emerald-50 text-emerald-600' }
  }
  // PROCESSING follows a successful payment (paymentStatus=PAID): spell that out
  // so a paid order is never mistaken for an unpaid one stuck in progress.
  if (normalized === 'PROCESSING') {
    return { label: getText('merchant.pages.processingPaid', '已付款·处理中'), className: 'bg-blue-50 text-blue-600' }
  }
  if (normalized === 'SHIPPED') {
    return { label: getText('merchant.pages.statShipped', '已发货'), className: 'bg-indigo-50 text-indigo-600' }
  }
  if (normalized === 'PROCESSING') {
    return { label: getText('merchant.pages.processing', '处理中'), className: 'bg-blue-50 text-blue-600' }
  }
  if (normalized === 'PAID') {
    return { label: getText('merchant.pages.statUnshipped', '待发货'), className: 'bg-orange-50 text-orange-600' }
  }
  if (normalized === 'CANCELLED' || normalized === 'REFUNDED') {
    return { label: getText('merchant.pages.statCancelled', '已取消'), className: 'bg-red-50 text-red-500' }
  }
  return { label: getText('merchant.pages.statUnpaid', '待支付'), className: 'bg-amber-50 text-amber-600' }
}

function formatDateTime(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value
  if (Number.isNaN(date.getTime())) return String(value)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function monthRange(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const first = `${now.getFullYear()}/${pad(now.getMonth() + 1)}/01`
  const last = new Date(now.getFullYear(), now.getMonth() + 1, 0)
  return `${first} - ${now.getFullYear()}/${pad(last.getMonth() + 1)}/${pad(last.getDate())}`
}

export default function OrdersPage() {
  const t = useT()
  const locale = useLocale()

  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback
    const translated = t(key)
    return translated === key ? fallback : translated
  }

  const [searchTerm, setSearchTerm] = useState('')
  const [selectedStatus, setSelectedStatus] = useState('all')
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [shipTarget, setShipTarget] = useState<any>(null)

  const { data: ordersData, isLoading } = useOrders({
    page: currentPage,
    limit: pageSize,
    search: searchTerm,
    status: selectedStatus !== 'all' ? selectedStatus : undefined,
  })
  const { data: dashboardData } = useAdminDashboard()
  const redeliverEsim = useRedeliverEsim()
  const [redeliveringId, setRedeliveringId] = useState<string | null>(null)

  const orders: Order[] = ordersData?.data || []
  const pagination = ordersData?.pagination
  // Sample rows fill the list on the demonstration instance only; a real store with no orders sees an empty state.
  const demoInstance = useDemoInstance()
  const usingDemoRows = demoInstance && !orders.length && !isLoading
  const rows = orders.length ? orders : usingDemoRows ? (DEMO_ROWS as unknown as Order[]) : []

  const byStatus = dashboardData?.ordersByStatus as Record<string, number> | undefined
  // The store's own counts; null when the overview could not be read, so the card says so instead of showing zero.
  const count = (statuses: string[]) => (byStatus ? statuses.reduce((sum, s) => sum + (byStatus[s] ?? 0), 0) : null)

  const exportCsv = () => {
    // Samples are there to be looked at, not exported.
    if (usingDemoRows) return
    const header = ['Order No.', 'Customer', 'Amount', 'Status', 'Created At']
    const lines = rows.map((order) => {
      return [
        orderLabel(order),
        `"${order.customer?.username || order.customer?.email || '--'}"`,
        String(order.totalAmount ?? 0),
        String(order.status ?? ''),
        order.createdAt ? formatDateTime(order.createdAt) : '',
      ].join(',')
    })
    const blob = new Blob([[header.join(','), ...lines].join('\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = 'orders.csv'
    anchor.click()
    URL.revokeObjectURL(url)
  }

  return (
    <PageShell>
      <div className="space-y-5">
        <PageHero
          title={getText('merchant.pages.ordersTitle', '订单管理')}
          description={getText('merchant.pages.ordersSubtitle', '管理所有订单，跟踪订单状态，处理发货和售后。')}
          art="orders"
        />
        {usingDemoRows ? <SampleDataNotice /> : null}

        {/* Stat cards */}
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">
          <MiniStatCard
            label={getText('merchant.pages.statAllOrders', '全部订单')}
            value={listFigure(dashboardData?.metrics?.totalOrders ?? pagination?.total, 1256, usingDemoRows)}
            change={sampleChange('12.5%', usingDemoRows)}
            changeType="increase"
            icon={ClipboardList}
            tone="blue"
          />
          <MiniStatCard
            label={getText('merchant.pages.statUnpaid', '待支付')}
            value={listFigure(count(['PENDING']), 24, usingDemoRows)}
            icon={Wallet}
            tone="orange"
          />
          <MiniStatCard
            label={getText('merchant.pages.statUnshipped', '待发货')}
            value={listFigure(count(['PAID', 'PROCESSING']), 38, usingDemoRows)}
            icon={PackageCheck}
            tone="purple"
          />
          <MiniStatCard
            label={getText('merchant.pages.statCompleted', '已完成')}
            value={listFigure(count(['COMPLETED', 'DELIVERED']), 1156, usingDemoRows)}
            change={sampleChange('19.3%', usingDemoRows)}
            changeType="increase"
            icon={CheckCircle2}
            tone="green"
          />
          <MiniStatCard
            label={getText('merchant.pages.statCancelled', '已取消')}
            value={listFigure(count(['CANCELLED']), 38, usingDemoRows)}
            icon={XCircle}
            tone="red"
          />
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-0 flex-1 sm:max-w-[300px]">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={searchTerm}
              onChange={(event) => {
                setSearchTerm(event.target.value)
                setCurrentPage(1)
              }}
              placeholder={getText('merchant.pages.searchOrders', '搜索订单号、客户、商品...')}
              className="h-9 w-full rounded-lg border border-[#eef1f6] bg-white pl-9 pr-3 text-sm text-slate-700 placeholder-slate-400 outline-none transition-colors focus:border-blue-300"
            />
          </div>
          <button
            type="button"
            className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#eef1f6] bg-white px-3 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50"
          >
            <CalendarDays className="h-4 w-4 text-slate-400" />
            {monthRange()}
            <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
          </button>
          <Select value={selectedStatus} onValueChange={(value) => { setSelectedStatus(value); setCurrentPage(1) }}>
            <SelectTrigger className="h-9 w-[130px] rounded-lg border-[#eef1f6] bg-white text-sm text-slate-600 shadow-none focus:ring-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{getText('merchant.pages.allStatuses', '全部状态')}</SelectItem>
              <SelectItem value="PENDING">{getText('merchant.pages.statUnpaid', '待支付')}</SelectItem>
              <SelectItem value="PAID">{getText('merchant.pages.statUnshipped', '待发货')}</SelectItem>
              <SelectItem value="PROCESSING">{getText('merchant.pages.processing', '处理中')}</SelectItem>
              <SelectItem value="COMPLETED">{getText('merchant.pages.statCompleted', '已完成')}</SelectItem>
              <SelectItem value="CANCELLED">{getText('merchant.pages.statCancelled', '已取消')}</SelectItem>
            </SelectContent>
          </Select>
          <div className="ml-auto">
            <button
              type="button"
              onClick={exportCsv}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[#eef1f6] bg-white px-4 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-50"
            >
              <Download className="h-4 w-4" />
              {getText('merchant.pages.export', '导出')}
            </button>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-hidden rounded-xl border border-[#eef1f6] bg-white shadow-[0_1px_3px_rgba(15,23,42,0.05)]">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-left">
              <thead>
                <tr className="border-b border-[#f4f6fa]">
                  <SortableTh label={getText('merchant.pages.colOrderNo', '订单号')} className="pl-4" />
                  <SortableTh label={getText('merchant.pages.colCustomer', '客户')} />
                  <SortableTh label={getText('merchant.pages.colItems', '商品')} />
                  <SortableTh label={getText('merchant.pages.colAmount', '金额')} />
                  <SortableTh label={getText('merchant.pages.colStatus', '状态')} />
                  <SortableTh label={getText('merchant.pages.colCreatedAt', '创建时间')} />
                  <th className="px-3 py-3 text-right text-xs font-medium text-slate-400">
                    {getText('merchant.pages.colActions', '操作')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f6fa]">
                {rows.map((order, index) => {
                  // A real order never borrows a sample value: what it lacks shows as blank.
                  const demo = usingDemoRows ? DEMO_ROWS[index % DEMO_ROWS.length] : undefined
                  // The order's formal number; the internal id shows only for an order that has
                  // not been given one yet (a sample row, or a real one just created).
                  const code = order.id ? orderLabel(order) : `#${String(demo?.code || '').replace(/^#/, '').slice(0, 8)}`
                  const customer = order.customer?.username || order.customer?.email || demo?.customer || '--'
                  const meta = statusMeta(String(order.status || demo?.status || ''), getText)
                  const created = order.createdAt ? formatDateTime(order.createdAt) : demo?.createdAt || '--'
                  const itemCount = Number(order.itemsCount ?? 0)
                    || (Array.isArray(order.itemsSummary) ? order.itemsSummary.length : 0) || 1
                  return (
                    <tr key={order.id ?? demo?.code ?? index} className="transition-colors hover:bg-[#f8fafc]">
                      <td className="py-3 pl-4 pr-3 text-sm font-semibold text-slate-900">{code}</td>
                      <td className="px-3 py-3 text-sm text-slate-600">{customer}</td>
                      <td className="px-3 py-3">
                        <div className="flex -space-x-1.5">
                          {(Array.isArray(order.itemsSummary) && order.itemsSummary.length > 0
                            ? order.itemsSummary
                            : [{ name: null, quantity: 1 }]
                          ).slice(0, 2).map((item: { name: string | null; quantity: number }, itemIndex: number) => (
                            <div
                              key={itemIndex}
                              title={item.name ?? undefined}
                              className={cn(
                                'flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br text-[11px] font-bold text-white ring-2 ring-white',
                                ITEM_ART[(orderIndexSeed(order) + itemIndex) % ITEM_ART.length],
                              )}
                            >
                              {itemInitial(item.name)}
                            </div>
                          ))}
                        </div>
                        {itemCount > 2 && (
                          <span className="ml-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#f1f4f9] px-1 text-[10px] font-semibold text-slate-500">
                            +{itemCount - 2}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-3 text-sm font-semibold text-slate-900">
                        {formatCurrency(order.totalAmount ?? demo?.amount ?? 0, order.currency)}
                      </td>
                      <td className="px-3 py-3">
                        <span className={cn('inline-flex items-center rounded-md px-2 py-1 text-xs font-medium', meta.className)}>
                          {meta.label}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-xs text-slate-400">{created}</td>
                      <td className="px-3 py-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          {order.fulfillmentKind === 'esim' ? (
                            <>
                              <span className={cn('inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium', esimMeta(order).className)}>
                                <Zap className="h-3 w-3" />
                                {esimMeta(order).label}
                              </span>
                              {/* Manual issue: for an order that has not gone out — paid or not, e.g. a
                                  review SIM for a creator — with a note for the record. */}
                              {fulfillEligible(order) && (
                                <button
                                  type="button"
                                  className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-600 transition-colors hover:bg-blue-100"
                                  onClick={() => setShipTarget(order)}
                                >
                                  <Zap className="h-3.5 w-3.5" />
                                  {getText('merchant.orders.ship.action', '发货')}
                                </button>
                              )}
                              {/* Re-drive the paid order's automation when it failed or stalled. */}
                              {!fulfillEligible(order) && shipEligible(String(order.status || demo?.status || '')) && esimRedeliverable(order) && (
                                <button
                                  type="button"
                                  title="重新触发自动化发货"
                                  disabled={redeliveringId === order.id}
                                  className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-700 transition-colors hover:bg-amber-100 disabled:opacity-50"
                                  onClick={() => {
                                    if (!order.id) return
                                    if (!window.confirm(`对订单 ${orderLabel(order)} 重新触发 eSIM 自动发货？`)) return
                                    setRedeliveringId(order.id)
                                    redeliverEsim.mutate(order.id, { onSettled: () => setRedeliveringId(null) })
                                  }}
                                >
                                  <RefreshCw className={cn('h-3.5 w-3.5', redeliveringId === order.id && 'animate-spin')} />
                                  重新下发
                                </button>
                              )}
                            </>
                          ) : (order.fulfillmentKind ?? 'shipping') === 'shipping' ? (
                            fulfillEligible(order) && (
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-600 transition-colors hover:bg-blue-100"
                                onClick={() => setShipTarget(order)}
                              >
                                <Truck className="h-3.5 w-3.5" />
                                {getText('merchant.orders.ship.action', '发货')}
                              </button>
                            )
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-2 py-1 text-xs font-medium text-slate-500">
                              数字交付
                            </span>
                          )}
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                              aria-label={getText('merchant.pages.colActions', '操作')}
                            >
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end" className="w-36 rounded-lg">
                            <DropdownMenuItem
                              className="cursor-pointer text-sm"
                              onClick={() => window.location.assign(`/${locale}/orders/${order.id}`)}
                            >
                              <Eye className="mr-2 h-3.5 w-3.5" />
                              {getText('merchant.pages.viewDetail', '查看详情')}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                        </div>
                      </td>
                    </tr>
                  )
                })}
                {rows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                      {getText('common.noData', '暂无数据')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <TablePagination
            total={usingDemoRows ? rows.length : pagination?.total ?? orders.length}
            page={usingDemoRows ? 1 : pagination?.page ?? currentPage}
            pageSize={pageSize}
            totalPages={usingDemoRows ? 1 : Math.max(pagination?.totalPages ?? 1, 1)}
            onPageChange={setCurrentPage}
            onPageSizeChange={(size) => {
              setPageSize(size)
              setCurrentPage(1)
            }}
            totalLabel={getText('merchant.pages.totalRecords', '共')}
            perPageLabel={getText('merchant.pages.perPage', '条/页')}
          />
        </div>
      </div>
      <ShipOrderDialog
        order={shipTarget}
        open={shipTarget != null}
        onOpenChange={(open) => { if (!open) setShipTarget(null) }}
        onSuccess={() => setShipTarget(null)}
      />
    </PageShell>
  )
}
