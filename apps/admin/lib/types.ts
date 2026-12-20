// User types
export interface User {
  id: string
  email: string
  name: string
  username: string
  avatar?: string
  role: UserRole
  isActive: boolean
  createdAt: string
  updatedAt: string
  lastLoginAt?: string | null
  lastLoginIp?: string | null
  recentEvents?: UserSecurityEvent[]
  totalOrders?: number
  totalSpent?: number
}

export interface UserSecurityEvent {
  id: string
  action: string
  source?: string
  ip?: string | null
  createdAt: string
}

export enum UserRole {
  ADMIN = 'ADMIN',
  USER = 'USER'
}

// Product types
export interface ProductVariant {
  id: string
  name: string
  price?: number
  salePrice?: number
  stock?: number
  baseStock?: number
  sku?: string
  skuCode?: string
  isActive?: boolean
  attributes?: any
}

export interface Product {
  id: string
  name: string
  description?: string | null
  requiresShipping?: boolean

  // Flattened List Fields
  categoryName?: string | null
  categoryId?: string | null
  skuCode?: string | null
  price?: number
  stock?: number
  isActive?: boolean
  variantsCount?: number

  // Detail Fields
  images?: string[]
  variants?: ProductVariant[]

  status?: string
  isFeatured?: boolean
  createdAt: string
  updatedAt: string
}

export interface Category {
  id: string
  name: string
  description?: string
  parentId?: string
  isActive: boolean
  createdAt: string
  updatedAt: string
}

export interface ProductImage {
  id: string
  url: string
  alt?: string
  isPrimary: boolean
  order: number
}

// How an order fulfills itself: BOSS eSIM orders self-provision on payment,
// physical goods use the manual ship flow, other digital items need neither.
export type FulfillmentKind = 'esim' | 'shipping' | 'digital'

export interface EsimFulfillment {
  status: string
  bossOrderNo?: string | null
  upstreamStatus?: string | null
  upstreamMsg?: string | null
  error?: string | null
  updatedAt?: string | null
}

// What an order is for the store's figures. `normal` is a sale. A `gift` (a
// sample, a review unit) or a `test` is an order like any other — it is
// fulfilled and stays in the list — but it is not a sale: the overview's sales
// figures leave it out and show what it was paid beside them. An administrator
// sets the kind; nothing else about the order moves.
export type OrderKind = 'normal' | 'gift' | 'test'

// One change of an order's kind: who made it, from what to what, and why.
export interface OrderKindChange {
  from: OrderKind
  to: OrderKind
  note: string | null
  at: string
  by: { username: string | null; email: string | null } | null
}

// Order types - Flattened list format
export interface Order {
  id: string
  // The order's formal number (BM + UTC date + sequence); missing only for an
  // order that has not been given one yet, when the id shows in its place.
  orderNumber?: string | null
  status: OrderStatus | string
  paymentStatus?: string
  totalAmount: number
  currency: string
  createdAt: string
  itemsCount?: number
  // Server-projected item chips (name + quantity, first three items).
  itemsSummary?: Array<{ name: string | null; quantity: number }>
  fulfillmentKind?: FulfillmentKind
  esimFulfillment?: EsimFulfillment
  // What the administrator wrote when they issued the order by hand.
  adminNote?: string | null
  // What the order is for the figures. Absent only when the core that answered
  // does not know of kinds, which is also how the pages tell that it cannot mark orders.
  kind?: OrderKind
  // Every change of the kind, the latest first. On the order's page.
  kindHistory?: OrderKindChange[]

  // Flattened customer info (for list). Native order payloads carry only a
  // top-level customerEmail, so customer and its fields are all optional.
  customer?: {
    id: string | null
    email: string | null
    username: string | null
  }
  customerEmail?: string | null
}

// Order detail type - Projected detail format
export interface OrderDetail {
  id: string
  orderNumber?: string | null
  status: OrderStatus | string
  paymentStatus?: string
  totalAmount: number
  currency: string
  notes?: string | null
  // What the administrator wrote when they issued the order by hand.
  adminNote?: string | null
  cancelReason?: string | null
  cancelledAt?: string | null
  createdAt: string
  updatedAt?: string
  customer?: {
    id: string | null
    email: string | null
    username: string | null
  }
  customerEmail?: string | null
  shippingAddress?: Address | null
  items: OrderDetailItem[]
  shipments?: OrderShipment[]
  fulfillmentKind?: FulfillmentKind
  esimFulfillment?: EsimFulfillment
  kind?: OrderKind
  kindHistory?: OrderKindChange[]
  paymentMethod?: string | null
  paymentAttempts?: number
  lastPaymentAttemptAt?: string | null
  expiresAt?: string | null
}

// Theme types
export interface ThemeMeta {
  slug: string
  name: string
  version: string
  description?: string
  author?: string
  previewImage?: string
  source: 'builtin' | 'installed' | 'local-zip' | 'official-market'
  type?: 'pack' | 'app'
  target: 'shop' | 'admin'
}

export interface ActiveTheme {
  slug: string
  version: string
  source: string
  type?: 'pack' | 'app'
  config: Record<string, any>
  activatedAt: string
  previousSlug?: string
}

// Plugin types
export interface PluginMetaWithState {
  slug: string
  name: string
  version: string
  description?: string
  author?: string
  source: 'installed' | 'builtin' | 'local-zip' | 'official-market'
  enabled: boolean
  deletedAt?: string | null
  uninstalled?: boolean
  configRequired?: boolean
  configReady?: boolean
  missingConfigFields?: string[]
}

export interface PluginState {
  slug: string
  enabled: boolean
  hidden?: boolean
  config: Record<string, any>
  configMeta?: PluginConfigMeta
  name?: string
  version?: string
  description?: string
  author?: string
  category?: string
  source?: string
  configSchema?: Record<string, any>
  configRequired?: boolean
  configReady?: boolean
  missingConfigFields?: string[]
  runtimeType?: 'internal-fastify' | 'external-http' | 'cloudflare-native'
  enabledAt?: string
  disabledAt?: string
}

export interface PluginConfigMeta {
  secretFields?: Record<string, {
    configured: boolean
  }>
}


export interface OrderDetailItem {
  id: string
  quantity: number
  unitPrice: number
  totalPrice: number
  productId: string | null
  productName: string | null
  variantId: string | null
  skuCode: string | null
  variantName: string | null
  fulfillmentStatus?: string | null
}

export interface OrderShipment {
  id: string
  carrier: string
  trackingNumber: string
  trackingUrl?: string | null
  status: string
  shippedAt?: string | null
  deliveredAt?: string | null
}

export enum OrderStatus {
  PENDING = 'PENDING',
  PAID = 'PAID',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  SHIPPED = 'SHIPPED',
  DELIVERED = 'DELIVERED',
  CANCELLED = 'CANCELLED',
  REFUNDED = 'REFUNDED'
}

export interface OrderItem {
  id: string
  productId: string
  product: Product
  quantity: number
  unitPrice: number
  price: number
  totalPrice: number
}

export interface Address {
  id: string
  recipientName?: string
  phone?: string
  street: string
  street2?: string | null
  city: string
  state: string
  zipCode: string
  country: string
}

// Statistics types - Unified DashboardStats for dashboard
export interface DashboardStats {
  // Core metrics
  totalUsers: number
  totalProducts: number
  totalOrders: number
  totalRevenue: number
  currency: string
  totalRevenueTrend: number
  totalOrdersTrend: number
  totalProductsTrend: number
  totalUsersTrend: number

  // Order status breakdown
  ordersByStatus: Record<string, number>

  // Recent activity
  recentOrders: Array<Order>
}

export interface ChartData {
  date: string
  value: number
  label?: string
}

// Pagination Params
export interface PaginationParams {
  page?: number
  limit?: number
  search?: string
  status?: string
}

// Form types
export interface LoginForm {
  email: string
  password: string
}

export interface ProductForm {
  name: string
  description?: string
  price: number
  stock?: number
  category?: string
  images?: string | string[]
  requiresShipping?: boolean
  variants?: Array<{
    name: string
    salePrice: number
    costPrice?: number | null
    baseStock: number
    skuCode?: string
    isActive?: boolean
  }>
}

export interface UserForm {
  name: string
  email: string
  role: UserRole
  isActive: boolean
}

// Permission types
export interface Permission {
  id: string
  resource: string
  action: string
  description?: string
}

export interface Role {
  id: string
  name: string
  description?: string
  permissions: Permission[]
}

// Cache types
export interface CacheStats {
  totalKeys: number
  memoryUsage: number
  hitRate: number
  missRate: number
}

// Plugin types
export interface Plugin {
  name: string
  version: string
  description: string
  author: string
  isEnabled: boolean
  config?: Record<string, unknown>
}

// Navigation types
export interface NavItem {
  title: string
  href: string
  icon: string
  badge?: string
  children?: NavItem[]
}

// Health Monitoring types
// Import SystemMetrics from shared package to avoid duplicate definitions
import type { SystemMetrics } from 'shared/observability'
export type { SystemMetrics }

export interface CheckMetrics {
  name: string
  totalCalls: number
  errorCount: number
  successCount: number
  errorRate: number
  avgResponseTime: number
  minResponseTime: number
  maxResponseTime: number
  lastError?: {
    message: string
    timestamp: string
  }
}

export interface RedisCacheStats {
  hitRate: number
  missRate: number
  keyCount: number
  memoryUsed: number
  memoryPeak: number
  evictedKeys: number
  connectedClients: number
  uptime: number
}

export interface HealthCheckResult {
  status: 'HEALTHY' | 'DEGRADED' | 'UNHEALTHY'
  checks: Record<string, {
    status: 'HEALTHY' | 'DEGRADED' | 'UNHEALTHY'
    message?: string
    timestamp: string
  }>
  timestamp: string
}

export interface DatabasePoolStatus {
  size: number
  active: number
  idle: number
  max: number
  waiting: number
  usage: number
}

export interface HealthMetricsResponse {
  system: SystemMetrics
  health: HealthCheckResult
  database: DatabasePoolStatus
  cache: RedisCacheStats
  responseMetrics: CheckMetrics[]
  uptimePercent: number
  timestamp: string
}

export interface AlertStatus {
  type: 'cpu' | 'memory' | 'disk' | 'error_rate' | 'response_time' | 'cache_hit_rate'
  value: number
  threshold: number
  severity: 'warning' | 'critical'
  message: string
  triggeredAt: string
}

export interface HealthSummaryResponse {
  status: 'healthy' | 'degraded' | 'unhealthy'
  alerts: AlertStatus[]
  uptime: number
  stats: {
    cpuUsage: number
    memoryUsage: number
    diskUsage: number
    errorRate: number
    avgResponseTime: number
    cacheHitRate: number
  }
  timestamp: string
}

// Error tracking types
// Values mirror the error-tracking API contract (both Node and Cloudflare
// native persist lowercase severities); display sites uppercase as needed.
export enum ErrorSeverity {
  CRITICAL = 'critical',
  ERROR = 'error',
  WARNING = 'warning',
  INFO = 'info'
}

export interface ErrorLog {
  id: string
  errorHash: string
  message: string
  stack?: string | null
  statusCode?: number | null
  path?: string | null
  method?: string | null
  severity: ErrorSeverity
  environment?: string | null
  firstSeenAt: string
  lastSeenAt: string
  occurrenceCount: number
  resolved: boolean
  resolvedAt?: string | null
  resolvedBy?: string | null
  userId?: string | null
  username?: string | null
  storeId?: string | null
  storeName?: string | null
  requestContext?: any
  userContext?: any
  storeContext?: any
  tags?: any
  metadata?: any
}

export interface ErrorListParams extends PaginationParams {
  severity?: ErrorSeverity
  resolved?: boolean
  startDate?: string
  endDate?: string
  sortBy?: 'lastSeenAt' | 'occurrenceCount' | 'firstSeenAt'
  sortOrder?: 'asc' | 'desc'
}

// Carrier picker for the ship dialog, served by the shipping plugin.
export interface ShipFormCarrier {
  code: string
  name: string
  nameZh: string
  aliases?: string[]
  trackingUrlTemplate?: string | null
  kuaidi100Code?: string | null
}

export type WaybillPrintMode = 'browser' | 'kuaimai' | 'kuaidi100_cloud'

export interface CloudPrintOptions {
  enabled: boolean
  ready: boolean
  defaultMode?: WaybillPrintMode
  missingFields: string[]
  activeMissingFields?: string[]
  printerSiid: string | null
  defaultCarrierCode: string | null
  defaultExpType: string
  defaultPayType: string
  defaultCargo: string | null
  senderConfigured: boolean
  carrierProfiles?: Record<string, {
    configured: boolean
    hasPartnerId: boolean
    tempId: string | null
    payType: string
    expType: string
  }>
  pickup?: {
    enabled: boolean
    ready: boolean
    missingFields: string[]
    defaultPayMode: 'online' | 'offline'
    kuaidi100Ready?: boolean
    yunyangReady?: boolean
    defaultPlatform?: 'kuaidi100' | 'yunyang'
    kuaimaiReady: boolean
    kuaimaiDeviceSn: string | null
  }
  browser?: { ready: boolean; missingFields: string[] }
  kuaimai?: {
    enabled: boolean
    ready: boolean
    missingFields: string[]
    deviceSn: string | null
    labelWidthMm: number
    labelHeightMm: number
  }
  kuaidi100Cloud?: {
    ready: boolean
    missingFields: string[]
    printerSiid: string | null
  }
}

export interface ShipFormOptions {
  available: boolean
  carriers: ShipFormCarrier[]
  defaultCarrierCode: string | null
  kuaidi100?: { enabled: boolean; callbackConfigured?: boolean }
  cloudPrint?: CloudPrintOptions
}

export interface CloudPrintOrderInput {
  printMode?: WaybillPrintMode
  carrierCode?: string
  siid?: string
  kuaimaiSn?: string
  cargo?: string
  count?: number
  remark?: string
  note?: string
  payType?: string
  expType?: string
  autoShip?: boolean
  recMan?: {
    name?: string
    mobile?: string
    printAddr?: string
  }
}

export interface CloudPrintOrderResult {
  orderId: string
  printMode?: WaybillPrintMode
  carrierCode: string
  carrierName: string
  kuaidicom: string
  trackingNumber: string | null
  trackingUrl: string | null
  taskId: string | null
  siid: string | null
  kuaimaiSn?: string | null
  kuaimaiDispatched?: boolean
  kuaimaiJobIds?: string[]
  kuaimaiError?: string | null
  labelImages?: string[]
  labelUrl?: string | null
  labelWidthMm?: number
  labelHeightMm?: number
  shipped: boolean
  replayed: boolean
  trackingSubscribed?: boolean
}

export interface OrderCloudPrintState {
  orderId: string
  printerSiid: string | null
  kuaimaiEnabled?: boolean
  kuaimaiDeviceSn?: string | null
  labelWidthMm?: number
  labelHeightMm?: number
  lastPrint: {
    taskId: string | null
    trackingNumber: string | null
    siid: string | null
    labelImages?: string[]
    labelUrl?: string | null
    createdAt: string
    updatedAt: string
  } | null
}

export interface PickupLabelData {
  orderId: string
  carrierName: string
  trackingNumber: string
  bulkpen: string | null
  destName: string | null
  pkgName: string | null
  recipientName: string
  recipientMobile: string
  recipientAddress: string
  senderName: string
  senderMobile: string
  senderAddress: string
  cargo: string
  remark: string | null
  payMode: 'online' | 'offline'
}

export interface PickupPrintOrderInput {
  platform?: 'yunyang' | 'kuaidi100'
  channelId?: string
  carrierCode?: string
  payMode?: 'online' | 'offline'
  printMode?: 'kuaimai' | 'browser' | 'none'
  kuaimaiSn?: string
  cargo?: string
  weight?: number
  weightKg?: number
  remark?: string
  note?: string
  autoShip?: boolean
  recMan?: {
    name?: string
    mobile?: string
    printAddr?: string
  }
}

export interface PickupPrintOrderResult {
  orderId: string
  carrierCode: string
  carrierName: string
  kuaidicom: string
  payMode: 'online' | 'offline'
  printMode: 'kuaimai' | 'browser' | 'none'
  trackingNumber: string | null
  trackingUrl: string | null
  taskId: string | null
  bulkpen: string | null
  kuaimaiSn: string | null
  kuaimaiDispatched: boolean
  kuaimaiJobIds: string[]
  kuaimaiError: string | null
  pickupLabel: PickupLabelData
  labelWidthMm: number
  labelHeightMm: number
  shipped: boolean
  replayed: boolean
  trackingSubscribed?: boolean
}

export interface CarrierCandidate {
  code: string
  name: string
  nameZh: string
  confidence: 'high' | 'medium'
}

export interface CarrierDetectResult {
  candidates: CarrierCandidate[]
  trackingNumber: string
}
