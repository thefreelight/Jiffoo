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
  orderNumber: string;
  id: string;
  userId: string;
  status: string;
  paymentStatus: string;
  paymentId?: string | null;
  paymentAttemptState?: string | null;
  refundRequired?: boolean;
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
  orderNumber: string;
  id: string;
  status: string;
  paymentStatus?: string;
  totalAmount: number;
  currency: string;
  createdAt: string;
  itemsCount?: number;
  itemQuantitySum: number;
  requiresPaymentReview: boolean;
  customer: {
    id: string | null;
    email: string | null;
    username: string | null;
  };
}

// Admin order item DTO
export interface AdminOrderItemDTO {
  productImages?: string[];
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

// Admin order detail DTO
export interface AdminOrderDetailDTO {
  orderNumber: string;
  customerOrderNumber: number;
  customerOrderCount: number;
  amounts: { subtotal: number; shipping: number; tax: number; taxInclusive: boolean; total: number };
  timeline: Array<{ at: string; fromStatus: string | null; toStatus: string; fromPaymentStatus: string | null; toPaymentStatus: string | null; actorType: string | null }>;
  id: string;
  userId: string;
  status: string;
  paymentStatus: string;
  totalAmount: number;
  currency: string;
  customerEmail?: string;
  shippingAddress: OrderAddressDTO | null;
  createdAt: string;
  updatedAt: string;
  notes?: string | null;
  paymentMethod?: string | null;
  canRecordManualPayment?: boolean;
  refundRequired?: boolean;
  canRefundOrder?: boolean;
  paymentAttemptState?: string | null;
  paymentReviews?: Array<{
    paymentId: string; attemptNumber?: number; status: string; amount: number; currency: string; failureReason: string | null;
    reviewResolution: string | null; reviewResolvedAt: string | null; reviewResolvedBy: string | null; reviewReference: string | null;
  }>;
  refundResolutions?: Array<{
    paymentId: string; providerPaymentId: string; amount: number; currency: string;
    status: 'pending' | 'resolved'; reference: string | null;
  }>;
  paymentAttempts?: number;
  lastPaymentAttemptAt?: string | null;
  expiresAt?: string | null;
  cancelReason?: string | null;
  cancelledAt?: string | null;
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
  | 'PROCESSING'
  | 'SHIPPED'
  | 'DELIVERED'
  | 'CANCELLED'
  | 'REFUNDED';

export type PaymentStatus =
  | 'PENDING'
  | 'PAID'
  | 'FAILED'
  | 'REFUNDED'
  | 'NOT_REQUIRED';
