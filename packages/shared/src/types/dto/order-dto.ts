/**
 * Order DTO Types
 * Strictly aligned with actual backend response structure (OrderService.formatOrderResponse)
 *
 * Backend returns the SAME shape for list / detail / create / cancel.
 * ShopOrderListItemDTO is kept as a lighter alias for list rendering;
 * ShopOrderDetailDTO is the full response type.
 */

// ============================================================================
// Order Item DTO  (backend: OrderItemResponse)
// ============================================================================

export interface OrderItemDTO {
  id: string;
  productId: string;
  productName: string;
  variantId: string;
  variantName?: string;
  variantAttributes?: Record<string, unknown> | null;
  quantity: number;
  unitPrice: number;
  totalPrice: number; // unitPrice * quantity (computed by backend)
  fulfillmentStatus: string | null;
  fulfillmentData: Record<string, unknown> | null;
}

// ============================================================================
// Shop Order List Item DTO  (GET /api/orders — paginated list)
// ============================================================================

export interface ShopOrderListItemDTO {
  orderNumber?: string;
  discountAmount?: number;
  shippingAmount?: number;
  appliedDiscounts?: Array<{kind: string; amount: number; slug?: string; id?: string}>;
  id: string;
  userId: string;
  status: string;
  paymentStatus: string;
  totalAmount: number;
  currency: string;
  shippingAddress: OrderAddressDTO | null;
  shipments: any[];
  items: OrderItemDTO[];
  createdAt: string;
  updatedAt: string;
  cancelReason: string | null;
  cancelledAt: string | null;
}

// ============================================================================
// Shop Order Detail DTO  (GET /api/orders/:id — single order)
// Backend returns exactly the same shape as list items.
// ============================================================================

export type ShopOrderDetailDTO = ShopOrderListItemDTO;

// ============================================================================
// Admin Order DTOs
// ============================================================================

// Admin order list item DTO (flattened customer info)
export interface AdminOrderListItemDTO {
  id: string;
  status: string;
  paymentStatus?: string;
  totalAmount: number;
  currency: string;
  createdAt: string;
  itemsCount?: number;
  customer: {
    id: string | null;
    email: string | null;
    username: string | null;
  };
}

// Admin order item DTO
export interface AdminOrderItemDTO {
  id: string;
  productId: string | null;
  quantity: number;
  unitPrice: number;
  totalPrice: number;
  productName: string | null;
  variantId: string | null;
  skuCode: string | null;
  variantName: string | null;
  fulfillmentStatus?: string;
  fulfillmentData?: Record<string, unknown> | null;
  product?: {
    id: string;
    name: string;
    images: string | null;
    category?: string;
  };
}

// How an order fulfills itself (see admin orders projection).
export type AdminFulfillmentKind = 'esim' | 'shipping' | 'digital';

export interface AdminEsimFulfillment {
  status: string;
  bossOrderNo?: string | null;
  upstreamStatus?: string | null;
  upstreamMsg?: string | null;
  error?: string | null;
  updatedAt?: string | null;
}

// What an order is for the store's figures (see domain/orders): a sale,
// unless an administrator marked it a gift or a test.
export type AdminOrderKind = 'normal' | 'gift' | 'test';

// One change of an order's kind: who made it, from what to what, and why.
export interface AdminOrderKindChange {
  from: AdminOrderKind;
  to: AdminOrderKind;
  note: string | null;
  at: string;
  by: { username: string | null; email: string | null } | null;
}

// Admin order detail DTO
export interface AdminOrderDetailDTO {
  id: string;
  // The order's formal number (BM + UTC date + sequence); missing only for an
  // order that has not been given one yet, when the id shows in its place.
  orderNumber?: string | null;
  userId: string;
  status: string;
  paymentStatus: string;
  fulfillmentKind?: AdminFulfillmentKind;
  esimFulfillment?: AdminEsimFulfillment;
  // What the order is for the figures. Absent on a core that does not know of kinds.
  kind?: AdminOrderKind;
  // Every change of the kind, the latest first.
  kindHistory?: AdminOrderKindChange[];
  totalAmount: number;
  currency: string;
  customerEmail?: string;
  shippingAddress: OrderAddressDTO | null;
  createdAt: string;
  updatedAt: string;
  notes?: string | null;
  // What the administrator wrote when they issued the order by hand.
  adminNote?: string | null;
  paymentMethod?: string | null;
  paymentAttempts?: number;
  lastPaymentAttemptAt?: string | null;
  expiresAt?: string | null;
  cancelReason?: string | null;
  cancelledAt?: string | null;
  stripePaymentIntentId?: string | null;
  payments?: Array<{
    id: string;
    paymentIntentId?: string | null;
    status: string;
  }>;
  customer?: {
    id: string | null;
    email: string | null;
    username: string | null;
  };
  shipments?: Array<{
    id: string;
    carrier: string;
    trackingNumber: string;
    status: string;
    shippedAt?: string | null;
    deliveredAt?: string | null;
  }>;
  items: AdminOrderItemDTO[];
  user?: {
    id: string;
    username: string;
    email: string;
  };
}

// ============================================================================
// Order Address DTO  (backend: OrderAddress model)
// ============================================================================

export interface OrderAddressDTO {
  id?: string;
  firstName?: string;
  lastName?: string;
  name?: string;
  recipientName?: string;
  phone?: string;
  street?: string;
  street2?: string;
  address?: string;
  addressLine1?: string;
  addressLine2?: string;
  city: string;
  state?: string;
  country: string;
  postalCode?: string;
  zipCode?: string;
  email?: string;
  isDefault?: boolean;
}

// ============================================================================
// Status Enums (union types matching backend constants)
// ============================================================================

export type OrderStatus =
  | 'PENDING'
  | 'PAID'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'REFUNDED';

export type PaymentStatus =
  | 'PENDING'
  | 'PAID'
  | 'FAILED'
  | 'REFUNDED';
