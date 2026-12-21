/**
 * Products list page — reference design layout:
 * gradient hero, four compact stat cards, toolbar (search / category /
 * status / add), product table, and pagination.
 */

'use client'

import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { productsApi, unwrapApiResponse } from '@/lib/api'
import { CoreProductActions } from '@/components/products/CoreProductActions'
import type { CoreProductFilter, ProductSelection } from '@/lib/api/core-products'
import Link from 'next/link'
import {
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  ShoppingBag,
  PackageCheck,
  PackageX,
  AlertTriangle,
  Trash2,
} from 'lucide-react'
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
import { ProductThumb } from '@/components/list/product-thumb'
import { getProductImage } from '@/lib/product-image'
import { PageHero, MiniStatCard, TablePagination, SortableTh } from '@/components/list/list-kit'
import { ProductArt, type ProductIconKind } from '@/components/dashboard/overview/product-art'
import { useProducts, useDeleteProduct, useProductStats, type Product as ApiProduct } from '@/lib/hooks/use-api'
import { formatCurrency, cn } from '@/lib/utils'

interface DemoRow {
  name: string
  category: string
  categoryIcon: ProductIconKind
  art: string
  sku: string
  price: number
  stock: number
  active: boolean
}

const DEMO_ROWS: DemoRow[] = [
  { name: '基础款T恤', category: '上衣 · 短袖', categoryIcon: 'shirt', art: 'from-slate-600 to-slate-800', sku: 'TSH001', price: 128, stock: 320, active: true },
  { name: '运动鞋', category: '鞋履 · 运动鞋', categoryIcon: 'sneaker', art: 'from-orange-200 to-orange-300', sku: 'SHO002', price: 89, stock: 286, active: true },
  { name: '棒球帽', category: '配饰 · 帽子', categoryIcon: 'cap', art: 'from-stone-500 to-stone-700', sku: 'HAT003', price: 59, stock: 243, active: true },
  { name: '休闲裤', category: '裤装 · 休闲', categoryIcon: 'pants', art: 'from-slate-400 to-slate-600', sku: 'PAN004', price: 199, stock: 190, active: false },
  { name: '双肩包', category: '箱包 · 背包', categoryIcon: 'backpack', art: 'from-neutral-500 to-neutral-700', sku: 'BAG005', price: 39, stock: 178, active: true },
]

export default function ProductsPage() {
  const t = useT()
  const locale = useLocale()

  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback
    const translated = t(key)
    return translated === key ? fallback : translated
  }

  const [searchTerm, setSearchTerm] = useState('')
  const [selectedCategory, setSelectedCategory] = useState('all')
  const [selectedStatus, setSelectedStatus] = useState('all')
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const selfHosted = process.env.NEXT_PUBLIC_JIFFOO_DEPLOYMENT === 'self-hosted'
  const client = useQueryClient()
  const [selection, setSelection] = useState<ProductSelection>({ mode: 'ids', ids: [] })
  const clearSelection = () => setSelection({ mode: 'ids', ids: [] })
  const filter: CoreProductFilter = {
    search: searchTerm || undefined,
    categoryId: selectedCategory === 'all' ? undefined : selectedCategory,
    status: selectedStatus === 'on' ? 'active' : selectedStatus === 'off' ? 'inactive' : undefined,
  }
  const categoriesQuery = useQuery({
    queryKey: ['categories', 'product-list'],
    enabled: selfHosted,
    queryFn: async () => {
      const categories: { id: string; name: string }[] = []
      for (let page = 1; ; page++) {
        const result = unwrapApiResponse(await productsApi.getCategories(page, 100))
        categories.push(...result.items)
        if (page >= result.totalPages || !result.items.length) return categories
      }
    },
  })

  const { data: productsData, isLoading, refetch } = useProducts({
    page: currentPage,
    limit: pageSize,
    search: searchTerm,
  }, selfHosted ? { categoryId: filter.categoryId, status: filter.status } : undefined)
  const { data: productStats } = useProductStats()
  const deleteProductMutation = useDeleteProduct()

  const products: ApiProduct[] = productsData?.data || []
  const pagination = productsData?.pagination
  const checked = (id: string) => selection.mode === 'ids' ? selection.ids.includes(id) : !selection.excludeIds?.includes(id)
  const pageIds = products.map(product => product.id)
  const pageChecked = pageIds.length > 0 && pageIds.every(checked)
  function toggle(ids: string[], select: boolean) {
    setSelection(previous => {
      const set = new Set(previous.mode === 'ids' ? previous.ids : previous.excludeIds)
      for (const id of ids) {
        if (select === (previous.mode === 'ids')) set.add(id)
        else set.delete(id)
      }
      return previous.mode === 'ids' ? { mode: 'ids', ids: [...set] } : { ...previous, excludeIds: [...set] }
    })
  }

  // Sample rows fill the list on the demonstration instance only; a real store with no products sees an empty state.
  const demoInstance = useDemoInstance()
  const usingDemoRows = demoInstance && !products.length && !isLoading
  const rows = products.length
    ? products
    : usingDemoRows
      ? (DEMO_ROWS as unknown as ApiProduct[])
      : []

  const categories = Array.from(
    new Set(products.map((product) => product.categoryName).filter(Boolean) as string[]),
  )

  const visibleRows = rows.filter((product) => {
    if (selfHosted) return true
    const categoryName = (product.categoryName as string | undefined) || ''
    const matchesCategory = selectedCategory === 'all' || categoryName === selectedCategory
    const matchesStatus =
      selectedStatus === 'all' || (selectedStatus === 'on' ? product.isActive !== false : product.isActive === false)
    return matchesCategory && matchesStatus
  })

  const total = usingDemoRows ? rows.length : pagination?.total ?? products.length
  const totalPages = usingDemoRows ? 1 : Math.max(pagination?.totalPages ?? 1, 1)

  const metrics = productStats?.metrics
  // Off shelf means not on sale, which is the catalog without the active products; it is not the same as out of stock.
  const offShelf =
    typeof metrics?.totalProducts === 'number' && typeof metrics?.activeProducts === 'number'
      ? Math.max(metrics.totalProducts - metrics.activeProducts, 0)
      : undefined
  const stats = {
    total: metrics?.totalProducts,
    active: metrics?.activeProducts,
    offShelf,
    lowStock: metrics?.lowStockProducts,
  }

  const handleDeleteProduct = async (id: string) => {
    if (window.confirm(getText('merchant.products.deleteConfirm', '确定要删除此商品吗？'))) {
      try {
        await deleteProductMutation.mutateAsync(id)
        await refetch()
      } catch (error) {
        console.error('Failed to delete product:', error)
      }
    }
  }

  const demoArt = (index: number) => DEMO_ROWS[index % DEMO_ROWS.length]

  return (
    <PageShell>
      <div className="space-y-5">
        <PageHero
          title={getText('merchant.pages.productsTitle', '商品管理')}
          description={getText('merchant.pages.productsSubtitle', '管理你的商品信息，支持多规格、库存、分类和上下架操作。')}
          art="products"
        />
        {usingDemoRows ? <SampleDataNotice /> : null}

        {/* Stat cards */}
        <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
          <MiniStatCard
            label={getText('merchant.pages.statAllProducts', '全部商品')}
            value={listFigure(stats.total, 320, usingDemoRows)}
            change={sampleChange('4.2%', usingDemoRows)}
            changeType="increase"
            icon={ShoppingBag}
            tone="blue"
          />
          <MiniStatCard
            label={getText('merchant.pages.statOnSale', '在售商品')}
            value={listFigure(stats.active, 286, usingDemoRows)}
            change={sampleChange('4.3%', usingDemoRows)}
            changeType="increase"
            icon={PackageCheck}
            tone="green"
          />
          <MiniStatCard
            label={getText('merchant.pages.statOffShelf', '下架商品')}
            value={listFigure(stats.offShelf, 24, usingDemoRows)}
            change={sampleChange('6.1%', usingDemoRows)}
            changeType="decrease"
            icon={PackageX}
            tone="red"
          />
          <MiniStatCard
            label={getText('merchant.pages.statLowStock', '低库存商品')}
            value={listFigure(stats.lowStock, 5, usingDemoRows)}
            change={sampleChange('16.7%', usingDemoRows)}
            changeType="decrease"
            icon={AlertTriangle}
            tone="orange"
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
                clearSelection()
              }}
              placeholder={getText('merchant.pages.searchProducts', '搜索商品名称、SKU、分类...')}
              className="h-9 w-full rounded-lg border border-[#eef1f6] bg-white pl-9 pr-3 text-sm text-slate-700 placeholder-slate-400 outline-none transition-colors focus:border-blue-300"
            />
          </div>
          <Select value={selectedCategory} onValueChange={(value) => { setSelectedCategory(value); setCurrentPage(1); clearSelection() }}>
            <SelectTrigger className="h-9 w-[130px] rounded-lg border-[#eef1f6] bg-white text-sm text-slate-600 shadow-none focus:ring-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{getText('merchant.pages.allCategories', '全部分类')}</SelectItem>
              {selfHosted && <SelectItem value="none">{t('merchant.catalog.uncategorized')}</SelectItem>}
              {selfHosted && categoriesQuery.data?.map(category => <SelectItem key={category.id} value={category.id}>{category.name}</SelectItem>)}
              {!selfHosted && categories.map((category) => (
                <SelectItem key={category} value={category}>{category}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={selectedStatus} onValueChange={value => { setSelectedStatus(value); if (selfHosted) { setCurrentPage(1); clearSelection() } }}>
            <SelectTrigger className="h-9 w-[120px] rounded-lg border-[#eef1f6] bg-white text-sm text-slate-600 shadow-none focus:ring-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{getText('merchant.pages.allStatuses', '全部状态')}</SelectItem>
              <SelectItem value="on">{getText('merchant.pages.statusOnSale', '在售')}</SelectItem>
              <SelectItem value="off">{getText('merchant.pages.statusOffShelf', '下架')}</SelectItem>
            </SelectContent>
          </Select>
          <div className="ml-auto">
            <Link
              href={`/${locale}/products/create`}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-700"
            >
              <Plus className="h-4 w-4" />
              {getText('merchant.pages.addProduct', '添加商品')}
            </Link>
          </div>
        </div>

        {selfHosted && <CoreProductActions filter={filter} selection={selection}
          count={selection.mode === 'ids' ? selection.ids.length : Math.max(0, total - (selection.excludeIds?.length ?? 0))}
          total={pagination?.total ?? 0} categories={categoriesQuery.data ?? []}
          selectAll={() => setSelection({ mode: 'filter', filter })} clear={clearSelection}
          refresh={() => Promise.all(['products', 'product-stats', 'categories'].map(key => client.invalidateQueries({ queryKey: [key] })))} />}

        {/* Table */}
        <div className="overflow-hidden rounded-xl border border-[#eef1f6] bg-white shadow-[0_1px_3px_rgba(15,23,42,0.05)]">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left">
              <thead>
                <tr className="border-b border-[#f4f6fa]">
                  <th className="w-10 px-4 py-3">
                    <input type="checkbox" className="h-4 w-4 rounded border-slate-300 accent-blue-600" aria-label={getText('merchant.products.listPage.selectAll', 'Select all')} disabled={usingDemoRows || (selfHosted && !pageIds.length)} checked={selfHosted ? pageChecked : undefined} onChange={selfHosted ? () => toggle(pageIds, !pageChecked) : undefined} />
                  </th>
                  <SortableTh label={getText('merchant.pages.colProduct', '商品')} />
                  <SortableTh label={getText('merchant.pages.colSku', 'SKU')} />
                  <SortableTh label={getText('merchant.pages.colPrice', '价格')} />
                  <SortableTh label={getText('merchant.pages.colStock', '库存')} />
                  <SortableTh label={getText('merchant.pages.colStatus', '状态')} />
                  <th className="px-3 py-3 text-right text-xs font-medium text-slate-400">
                    {getText('merchant.pages.colActions', '操作')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#f4f6fa]">
                {visibleRows.map((product, index) => {
                  // A real product never borrows a sample value or a sample picture.
                  const demo = usingDemoRows ? demoArt(index) : undefined
                  const imageUrl = getProductImage(product)
                  const name = product.name || demo?.name || product.id || '--'
                  const category = product.categoryName || demo?.category || '--'
                  const stock = product.stock ?? demo?.stock ?? 0
                  const active = demo ? demo.active : product.isActive !== false
                  return (
                    <tr key={product.id ?? `${name}-${index}`} className="group transition-colors hover:bg-[#f8fafc]">
                      <td className="px-4 py-3">
                        <input type="checkbox" className="h-4 w-4 rounded border-slate-300 accent-blue-600" aria-label={`Select ${name}`} disabled={usingDemoRows} checked={selfHosted ? checked(product.id) : undefined} onChange={selfHosted ? () => toggle([product.id], !checked(product.id)) : undefined} />
                      </td>
                      <td className="px-3 py-3">
                        <div className="flex items-center gap-3">
                          {imageUrl ? (
                            <img src={imageUrl} alt={name} className="h-10 w-10 shrink-0 rounded-lg object-cover" />
                          ) : demo ? (
                            <ProductArt icon={demo.categoryIcon} art={demo.art} className="h-10 w-10 shrink-0" />
                          ) : (
                            <ProductThumb name={name} className="h-10 w-10" />
                          )}
                          <div className="min-w-0">
                            <p className="truncate text-sm font-medium text-slate-900">{name}</p>
                            <p className="truncate text-xs text-slate-400">{category}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-3 text-sm text-slate-600">{product.skuCode || demo?.sku || '--'}</td>
                      <td className="px-3 py-3 text-sm font-medium text-slate-900">
                        {formatCurrency(product.price ?? demo?.price ?? 0)}
                      </td>
                      <td className="px-3 py-3 text-sm text-slate-600">{stock}</td>
                      <td className="px-3 py-3">
                        <span
                          className={cn(
                            'inline-flex items-center rounded-md px-2 py-1 text-xs font-medium',
                            active ? 'bg-emerald-50 text-emerald-600' : 'bg-slate-100 text-slate-500',
                          )}
                        >
                          {active
                            ? getText('merchant.pages.statusOnSale', '在售')
                            : getText('merchant.pages.statusOffShelf', '下架')}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right">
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
                          <DropdownMenuContent align="end" className="w-32 rounded-lg">
                            {!usingDemoRows && (
                              <DropdownMenuItem
                                className="cursor-pointer text-sm"
                                onClick={() => window.location.assign(`/${locale}/products/${product.id}/edit`)}
                              >
                                <Pencil className="mr-2 h-3.5 w-3.5" />
                                {getText('merchant.pages.edit', '编辑')}
                              </DropdownMenuItem>
                            )}
                            {!usingDemoRows && (
                              <DropdownMenuItem
                                className="cursor-pointer text-sm text-red-500 focus:text-red-600"
                                onClick={() => handleDeleteProduct(String(product.id))}
                              >
                                <Trash2 className="mr-2 h-3.5 w-3.5" />
                                {getText('merchant.pages.delete', '删除')}
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </td>
                    </tr>
                  )
                })}
                {visibleRows.length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                      {getText('merchant.products.noProducts', '暂无商品')}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <TablePagination
            total={total}
            page={usingDemoRows ? 1 : pagination?.page ?? currentPage}
            pageSize={pageSize}
            totalPages={totalPages}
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
    </PageShell>
  )
}
