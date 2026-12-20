// User types
export interface Customer {
  id: string; username: string; email: string; avatar: string | null; locale: string | null;
  isActive: boolean; emailVerified: boolean; createdAt: string; updatedAt: string;
  orderCount: number; paidTotal: number; currency: string; lastOrderAt: string | null;
}
export interface CustomerDetail extends Customer {
  recentOrders: { orderNumber: string; id: string; status: string; paymentStatus: string; totalAmount: number; currency: string; createdAt: string }[];
  latestShippingAddress: (import('shared').OrderAddressDTO & { orderId: string; orderNumber: string }) | null;
}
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

// Order types - Flattened list format
export interface Order {
  orderNumber: string
  id: string
  status: OrderStatus | string
  paymentStatus?: string
  totalAmount: number
  currency: string
  createdAt: string
  itemsCount?: number
  itemQuantitySum: number
  requiresPaymentReview: boolean

  // Flattened customer info (for list)
  customer: {
    id: string | null
    email: string | null
    username: string | null
  }
}

// Order detail type - Projected detail format
export interface OrderDetail {
  orderNumber: string
  amounts: { subtotal: number; shipping: number; tax: number; taxInclusive: boolean; total: number }
  timeline: Array<{ at: string; fromStatus: string | null; toStatus: string; fromPaymentStatus: string | null; toPaymentStatus: string | null; actorType: string | null }>
  paymentReviews?: Array<{ paymentId: string; status: string; amount: number; currency: string; failureReason: string | null; reviewResolution: string | null; reviewReference: string | null; reviewResolvedAt: string | null; reviewResolvedBy: string | null }>
  id: string
  status: OrderStatus | string
  paymentStatus?: string
  totalAmount: number
  currency: string
  notes?: string | null
  cancelReason?: string | null
  cancelledAt?: string | null
  createdAt: string
  updatedAt?: string
  customer: {
    id: string | null
    email: string | null
    username: string | null
  }
  shippingAddress?: Address | null
  items: OrderDetailItem[]
  shipments?: OrderShipment[]
  paymentMethod?: string | null
  canRecordManualPayment?: boolean
  refundRequired?: boolean
  canRefundOrder?: boolean
  refundResolutions?: Array<{ paymentId: string; providerPaymentId: string; amount: number; currency: string; status: 'pending' | 'resolved'; reference: string | null }>
  paymentAttemptState?: string | null
  paymentAttempts?: number
  lastPaymentAttemptAt?: string | null
  expiresAt?: string | null
}

// Plugin types
export interface PluginMetaWithState {
  lastFailureAt?: string | null
  lastFailureMessage?: string | null
  packageState?: { status: 'available' | 'unavailable' | 'corrupt'; code: string | null }
  slug: string
  name: string
  version: string
  category?: string
  description?: string
  author?: string
  source: 'installed' | 'builtin' | 'local-zip' | 'marketplace'
  trustLevel?: 'builtin' | 'signed' | 'unsigned' | null
  signingRoot?: 'official' | 'test' | null
  enabled: boolean
  deletedAt?: string | null
  uninstalled?: boolean
  configRequired?: boolean
  configReady?: boolean
  missingConfigFields?: string[]
}

export interface PluginState {
  uninstalled?: boolean
  packageState?: PluginMetaWithState['packageState']
  publisherId?: string | null
  declaredCapabilities?: string[]
  lastFailureAt?: string | null
  lastFailureMessage?: string | null
  trustLevel?: 'builtin' | 'signed' | 'unsigned' | null
  signingRoot?: 'official' | 'test' | null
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
  runtimeType?: 'internal-fastify'
  enabledAt?: string
  disabledAt?: string
  /** The permissions the services this plugin calls need. */
  servicePermissions?: string[]
  adminActions?: string[]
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
  status: string
  shippedAt?: string | null
  deliveredAt?: string | null
}

export enum OrderStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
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
  recentOrders: Array<Omit<Order, 'itemQuantitySum' | 'requiresPaymentReview'>>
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
  spuCode?: string
  isActive?: boolean
  categoryId?: string | null
  translations?: Array<{ locale: string; name: string; description?: string | null }>
  name: string
  description?: string
  price: number
  stock?: number
  category?: string
  images?: string | string[]
  requiresShipping?: boolean
  variants?: Array<{
    id?: string
    attributes?: Record<string, unknown>
    name: string
    salePrice: number
    costPrice?: number | null
    stock: number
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

export interface HealthSummaryResponse {
  worker: {
    running: boolean
    instances: number
    lastBeatAt: string | null
  }
  status: 'healthy' | 'degraded' | 'unhealthy'
  database: {
    status: 'ok' | 'error'
  }
  redis: {
    status: 'ok' | 'error'
  }
  pluginRuntime: {
    status: 'ok'
    loaded: number
  }
  version: string
  uptime: number
  gitSha: string
}

