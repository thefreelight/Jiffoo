/**
 * OrderService Unit Tests
 *
 * Coverage:
 * - quote-backed placement and invalid purchase preparation
 * - cancelOrder: success (restores stock), order not found, non-pending order
 * - completeOrder: success (updates status, sends push, fires hooks), order not found, already completed
 * - refundOrder: success (creates refund, restores stock, fires hooks), order not found, already refunded
 * - getUserOrders: pagination with status filter
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks - declared before the service import so vi.mock hoisting works
// ---------------------------------------------------------------------------

vi.mock('@/config/database', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    product: { findMany: vi.fn() },
    systemSettings: { findUnique: vi.fn().mockResolvedValue({ settings: {} }) },
    order: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      count: vi.fn(),
    },
    refund: { create: vi.fn(), findUnique: vi.fn() },
    refundLedger: { create: vi.fn() },
    paymentLedger: { create: vi.fn() },
    payment: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    fulfillmentUnit: { createMany: vi.fn().mockResolvedValue({ count: 2 }), updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
    cart: { findUnique: vi.fn().mockResolvedValue(null) },
    eventRecord: { create: vi.fn().mockResolvedValue({ id: 'event-1' }) },
    eventDelivery: { create: vi.fn().mockResolvedValue({ id: 'delivery-1' }), createMany: vi.fn().mockResolvedValue({ count: 0 }) },
    $queryRaw: vi.fn(async (query: any) => {
      const sql = (Array.isArray(query) ? query : query.strings ?? []).join(' ');
      if (sql.includes('order_number_counters')) return [{ last_value: 1 }];
      return sql.includes('clock_timestamp()') ? [{ now: new Date('2025-06-01T12:00:00Z') }] : [];
    }),
    $transaction: vi.fn((fn: (tx: unknown) => unknown) => fn(prisma)),
  },
}));

vi.mock('@/core/settings/service', () => ({
  systemSettingsService: {
    getShopCurrency: vi.fn().mockResolvedValue('USD'),
    getCheckoutCountriesRequireStatePostal: vi.fn().mockResolvedValue(['US', 'CA']),
  },
}));

vi.mock('@/core/order/status-history', () => ({
  recordOrderStatusHistory: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/core/notifications/service', () => ({
  createOrderNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/core/logger/unified-logger', () => ({
  LoggerService: {
    logError: vi.fn(),
    logSystem: vi.fn(),
  },
}));


vi.mock('@/core/inventory/service', () => ({
  InventoryService: {
    getAvailableStockByVariantIds: vi.fn(),
    decrementStock: vi.fn().mockResolvedValue({ productId: 'prod-1', membershipChanged: false }),
    incrementStock: vi.fn().mockResolvedValue({ productId: 'prod-1', membershipChanged: false }),
  },
}));

vi.mock('@/core/checkout', async importOriginal => ({
  ...await importOriginal<typeof import('@/core/checkout')>(),
  CheckoutService: { priceOrder: vi.fn() },
  lockCheckoutConfirmation: vi.fn(async () => ({ assertFresh: vi.fn() })),
}));

vi.mock('@/core/extensions/registry', () => ({
  resolveSingleProvider: vi.fn(),
}));

vi.mock('@/core/extensions/runtime/plugin-runtime', () => ({
  callContract: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Imports (after mocks)
// ---------------------------------------------------------------------------

import { OrderService } from '@/core/order/service';
import { previewOrderPlacement } from '@/core/order/pipeline';
import { applyPaymentFailed, applyPaymentSucceeded } from '@/core/order/payment-boundary';
import { systemSettingsService } from '@/core/settings/service';
import { prisma } from '@/config/database';
import { InventoryService } from '@/core/inventory/service';
import { CheckoutService, lockCheckoutConfirmation } from '@/core/checkout';
import { resolveSingleProvider } from '@/core/extensions/registry';
import { callContract } from '@/core/extensions/runtime/plugin-runtime';

// ---------------------------------------------------------------------------
// Typed mock helpers
// ---------------------------------------------------------------------------

const mockPrisma = prisma as unknown as {
  user: { findUnique: ReturnType<typeof vi.fn> };
  product: { findMany: ReturnType<typeof vi.fn> };
  order: {
    create: ReturnType<typeof vi.fn>;
    findFirst: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    findMany: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
    count: ReturnType<typeof vi.fn>;
  };
  refund: { create: ReturnType<typeof vi.fn>; findUnique: ReturnType<typeof vi.fn> };
  refundLedger: { create: ReturnType<typeof vi.fn> };
  paymentLedger: { create: ReturnType<typeof vi.fn> };
  $queryRaw: ReturnType<typeof vi.fn>;
  $transaction: ReturnType<typeof vi.fn>;
};

const mockInventory = InventoryService as unknown as {
  getAvailableStockByVariantIds: ReturnType<typeof vi.fn>;
  decrementStock: ReturnType<typeof vi.fn>;
  incrementStock: ReturnType<typeof vi.fn>;
};

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const NOW = new Date('2025-06-01T12:00:00Z');

const TEST_USER = { email: 'buyer@example.com' };

const TEST_PRODUCT = {
  id: 'prod-1',
  name: 'Widget',
  productType: 'physical',
  typeData: { images: ['widget.png'] },
  translations: [],
  requiresShipping: false,
  isActive: true,
  variants: [
    { id: 'var-1', name: 'Default', salePrice: 25, isActive: true, skuCode: null, attributes: null },
  ],
};

const makeCreatedOrder = (overrides: Record<string, unknown> = {}) => ({
  id: 'order-1', orderNumber: 'JF-20261012-0001',
  userId: 'user-1',
  status: 'PENDING',
  paymentStatus: 'PENDING',
  subtotalAmount: 50,
  totalAmount: 50,
  shippingAddress: null,
  cancelReason: null,
  cancelledAt: null,
  createdAt: NOW,
  updatedAt: NOW,
  items: [
    {
      id: 'item-1',
      productId: 'prod-1',
      variantId: 'var-1',
      quantity: 2,
      unitPrice: 25,
      lineTotal: 50,
      catalogSnapshot: { source: 'order-time', productId: 'prod-1', variantId: 'var-1', productName: 'Widget', variantName: 'Default', skuCode: null, variantAttributes: null, productType: 'physical', productTypeData: null, productImages: [], productTranslations: {} },
    },
  ],
  ...overrides,
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('OrderService', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Re-apply default mock returns that are needed across most tests
    mockPrisma.refund.findUnique.mockResolvedValue(null);
    mockPrisma.refundLedger.create.mockResolvedValue({});
    mockPrisma.paymentLedger.create.mockResolvedValue({});
    mockInventory.getAvailableStockByVariantIds.mockResolvedValue(new Map([['var-1', 10]]));
    vi.mocked(CheckoutService.priceOrder).mockResolvedValue({
      shipping: { id: 'free-shipping:free', providerSlug: 'free-shipping', label: 'Free shipping', amountMinor: 0 },
      paymentAccounts: [],
      unpaidTimeoutMinutes: 4320,
      tax: { pricesIncludeTax: false, lines: [], totalTaxMinor: 0 },
    });
    (resolveSingleProvider as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (callContract as ReturnType<typeof vi.fn>).mockResolvedValue({ unpaidTimeoutMinutes: 4320, supportedCurrencies: ['USD'], account: { namespace: 'fixture', merchantAccount: 'fixture', environment: 'test' } });
    (mockPrisma.$transaction as ReturnType<typeof vi.fn>).mockImplementation(
      (fn: (tx: unknown) => unknown) => fn(mockPrisma)
    );
  });

  // -----------------------------------------------------------------------
  // Quote-backed placement
  // -----------------------------------------------------------------------

  describe('placeConfirmedOrder', () => {
    const orderData = {
      items: [{ productId: 'prod-1', variantId: 'var-1', quantity: 2 }],
      shippingAddress: { firstName: 'Buyer', lastName: 'One', phone: '+1', addressLine1: '1 Test St', city: 'Test', state: 'CA', postalCode: '94016', country: 'US' },
      shippingOptionId: 'free-shipping:free',
      paymentMethod: 'manual-payment',
      expectedTotal: '50.00',
      idempotencyKey: 'idem-order-1',
    };
    const buyer = { userId: 'user-1', classification: 'NORMAL' as const };
    async function place(data = orderData) {
      const preview = await previewOrderPlacement(data, buyer);
      return OrderService.placeConfirmedOrder(data, { ...buyer, quoteId: 'a44c9fc9-2b22-4323-9600-77bb30b12364',
        transactionDigest: preview.digest, beforeWrite: async () => {}, validateWrite: async () => {}, fencePricingAuthority: async () => {} });
    }
    it.each([[[]], [['DE']]])('allows omitted state and postal code when the configured list %j excludes the destination', async countries => {
      vi.mocked(systemSettingsService.getCheckoutCountriesRequireStatePostal).mockResolvedValueOnce(countries).mockResolvedValueOnce(countries);
      mockPrisma.user.findUnique.mockResolvedValue(TEST_USER);
      mockPrisma.product.findMany.mockResolvedValue([TEST_PRODUCT]);
      mockPrisma.order.create.mockResolvedValue(makeCreatedOrder());
      await expect(place({ ...orderData, shippingAddress: { ...orderData.shippingAddress, state: '', postalCode: '' } })).resolves.toMatchObject({ order: { id: 'order-1' }, replayed: false });
    });
    it('requires both state and postal code for a configured destination', async () => {
      vi.mocked(systemSettingsService.getCheckoutCountriesRequireStatePostal).mockResolvedValueOnce(['US']);
      mockPrisma.user.findUnique.mockResolvedValue(TEST_USER);
      mockPrisma.product.findMany.mockResolvedValue([TEST_PRODUCT]);
      await expect(previewOrderPlacement({ ...orderData, shippingAddress: { ...orderData.shippingAddress, state: '', postalCode: '' } }, buyer)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
      expect(mockPrisma.order.create).not.toHaveBeenCalled();
    });

    it('should validate products, calculate total, create order, emit event, and deduct stock', async () => {
      const createdOrder = makeCreatedOrder();

      mockPrisma.user.findUnique.mockResolvedValue(TEST_USER);
      mockPrisma.product.findMany.mockResolvedValue([TEST_PRODUCT]);
      mockPrisma.order.create.mockResolvedValue(createdOrder);
      mockInventory.getAvailableStockByVariantIds.mockResolvedValue(new Map([['var-1', 10]]));

      const result = await place();
      expect(lockCheckoutConfirmation).toHaveBeenCalledWith(mockPrisma, expect.objectContaining({
        quoteId: 'a44c9fc9-2b22-4323-9600-77bb30b12364', userId: 'user-1',
      }));

      // Verified user exists (read through the auth module's public identity projection)
      expect(mockPrisma.user.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'user-1' } }),
      );

      // Batch-fetched products
      expect(mockPrisma.product.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['prod-1'] } },
        include: { variants: true },
      });

      // Created order with correct total (25 * 2 = 50)
      expect(mockPrisma.order.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            subtotalAmount: 50,
            totalAmount: 50,
            status: 'PENDING',
            paymentStatus: 'PENDING',
            checkoutQuote: { connect: { id: 'a44c9fc9-2b22-4323-9600-77bb30b12364' } },
          }),
        })
      );

      // Deducted stock
      expect(mockInventory.decrementStock).toHaveBeenCalledWith(
        mockPrisma,
        'var-1',
        2,
        expect.objectContaining({ type: expect.any(String) })
      );

      // Returns formatted response
      expect(result.replayed).toBe(false);
      expect(result.order).toMatchObject({
          id: 'order-1', orderNumber: 'JF-20261012-0001',
          userId: 'user-1',
          totalAmount: 50,
          currency: 'USD',
          status: 'PENDING',
      });
    });

    it('should throw when order has no items', async () => {
      mockPrisma.user.findUnique.mockResolvedValue(TEST_USER);

      await expect(
        previewOrderPlacement({ ...orderData, items: [], expectedTotal: '0.00', idempotencyKey: 'empty-order' }, buyer)
      ).rejects.toThrow('Order must contain at least one item');

      expect(mockPrisma.order.create).not.toHaveBeenCalled();
    });

    it('should throw when a variant has insufficient stock', async () => {
      const insufficientStockProduct = {
        ...TEST_PRODUCT,
        variants: [
          { id: 'var-1', name: 'Default', salePrice: 25, isActive: true },
        ],
      };

      mockPrisma.user.findUnique.mockResolvedValue(TEST_USER);
      mockPrisma.product.findMany.mockResolvedValue([insufficientStockProduct]);
      mockInventory.getAvailableStockByVariantIds.mockResolvedValue(new Map([['var-1', 1]]));

      await expect(
        previewOrderPlacement({
          items: [{ productId: 'prod-1', variantId: 'var-1', quantity: 5 }],
          shippingAddress: orderData.shippingAddress,
          shippingOptionId: 'free-shipping:free',
          paymentMethod: 'manual-payment',
          expectedTotal: '125.00',
          idempotencyKey: 'idem-order-2',
        }, buyer)
      ).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });

      expect(mockPrisma.order.create).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // cancelOrder
  // -----------------------------------------------------------------------

  describe('cancelOrder', () => {
    it('should restore stock and update status to CANCELLED', async () => {
      const pendingOrder = makeCreatedOrder({ status: 'PENDING' });
      const cancelledOrder = makeCreatedOrder({
        status: 'CANCELLED',
        cancelReason: 'Changed mind',
        cancelledAt: NOW,
      });

      mockPrisma.order.findFirst.mockResolvedValue(pendingOrder);
      mockPrisma.order.update.mockResolvedValue(cancelledOrder);

      const result = await OrderService.cancelOrder('order-1', 'user-1', 'Changed mind');

      // Restored stock (increment)
      expect(mockInventory.incrementStock).toHaveBeenCalledWith(
        mockPrisma,
        'var-1',
        2,
        expect.objectContaining({ type: expect.any(String) })
      );

      // Updated order to CANCELLED
      expect(mockPrisma.order.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'order-1' },
          data: expect.objectContaining({
            status: 'CANCELLED',
            cancelReason: 'Changed mind',
          }),
        })
      );

      expect(result.status).toBe('CANCELLED');
    });

    it('should throw when order is not found', async () => {
      mockPrisma.order.findFirst.mockResolvedValue(null);

      await expect(
        OrderService.cancelOrder('nonexistent', 'user-1', 'reason')
      ).rejects.toMatchObject({ code: 'NOT_FOUND', statusCode: 404 });
    });

    it('should reject cancellation outside the pending state', async () => {
      const shippedOrder = makeCreatedOrder({ status: 'SHIPPED' });
      mockPrisma.order.findFirst.mockResolvedValue(shippedOrder);

      await expect(
        OrderService.cancelOrder('order-1', 'user-1', 'reason')
      ).rejects.toThrow('Invalid order transition from SHIPPED to CANCELLED');

      expect(mockPrisma.order.update).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // getUserOrders
  // -----------------------------------------------------------------------

  describe('getUserOrders', () => {
    it('should return paginated orders with status filter', async () => {
      const orders = [makeCreatedOrder()];

      mockPrisma.order.findMany.mockResolvedValue(orders);
      mockPrisma.order.count.mockResolvedValue(1);

      const result = await OrderService.getUserOrders('user-1', 1, 10, 'PENDING');

      // Applied correct where clause with status filter
      expect(mockPrisma.order.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { userId: 'user-1', status: 'PENDING' },
          skip: 0,
          take: 10,
          orderBy: { createdAt: 'desc' },
        })
      );

      expect(mockPrisma.order.count).toHaveBeenCalledWith({
        where: { userId: 'user-1', status: 'PENDING' },
      });

      expect(result).toMatchObject({
        page: 1,
        limit: 10,
        total: 1,
        totalPages: 1,
      });
      expect(result.items).toHaveLength(1);
      expect(result.items[0].id).toBe('order-1');
      expect(result.items[0].currency).toBe('USD');
    });
  });

  // -----------------------------------------------------------------------
  // the state transitions of the order state machine
  // -----------------------------------------------------------------------

  describe('applyPaymentSucceeded', () => {
    it('writes the paid state with the state it read as its own predicate', async () => {
      mockPrisma.order.findUnique.mockResolvedValue(makeCreatedOrder({ status: 'PENDING', paymentStatus: 'PENDING' }));
      mockPrisma.order.updateMany.mockResolvedValue({ count: 1 });

      const decision = await applyPaymentSucceeded(mockPrisma as any, {
        orderId: 'order-1', actorType: 'system',
      });

      expect(mockPrisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', status: 'PENDING', paymentStatus: 'PENDING' },
        data: { status: 'PROCESSING', paymentStatus: 'PAID' },
      });
      expect(decision).toMatchObject({
        status: 'PROCESSING', paymentStatus: 'PAID', changed: true,
        refundRequired: false, refundReason: null,
      });
    });

    it('does not overwrite a newer state and keeps the decision truthful when the expected state no longer holds', async () => {
      mockPrisma.order.findUnique
        .mockResolvedValueOnce(makeCreatedOrder({ status: 'PENDING', paymentStatus: 'PENDING' }))
        .mockResolvedValueOnce(makeCreatedOrder({ status: 'PROCESSING', paymentStatus: 'PAID' }));
      mockPrisma.order.updateMany.mockResolvedValue({ count: 0 });

      const decision = await applyPaymentSucceeded(mockPrisma as any, {
        orderId: 'order-1', actorType: 'system',
      });

      // The write that lost the race carries the state it read, so it never
      // overwrites the newer state of the order.
      expect(mockPrisma.order.updateMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', status: 'PENDING', paymentStatus: 'PENDING' },
        data: { status: 'PROCESSING', paymentStatus: 'PAID' },
      });
      expect(decision).toMatchObject({
        status: 'PROCESSING', paymentStatus: 'PAID', changed: false,
        refundRequired: true, refundReason: 'additional_successful_payment',
      });
    });
  });

  describe('applyPaymentFailed', () => {
    it('writes the failed state with the state it read as its own predicate', async () => {
      mockPrisma.order.findUnique.mockResolvedValue(makeCreatedOrder({ status: 'PENDING', paymentStatus: 'PENDING' }));
      mockPrisma.order.updateMany.mockResolvedValue({ count: 1 });

      const decision = await applyPaymentFailed(mockPrisma as any, {
        orderId: 'order-1', actorType: 'system',
      });

      expect(mockPrisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', status: 'PENDING', paymentStatus: 'PENDING' },
        data: { paymentStatus: 'FAILED' },
      });
      expect(decision).toMatchObject({ status: 'PENDING', paymentStatus: 'FAILED', changed: true });
    });

    it('does not downgrade a paid order when the expected state no longer holds', async () => {
      mockPrisma.order.findUnique
        .mockResolvedValueOnce(makeCreatedOrder({ status: 'PENDING', paymentStatus: 'PENDING' }))
        .mockResolvedValueOnce(makeCreatedOrder({ status: 'PROCESSING', paymentStatus: 'PAID' }));
      mockPrisma.order.updateMany.mockResolvedValue({ count: 0 });

      const decision = await applyPaymentFailed(mockPrisma as any, {
        orderId: 'order-1', actorType: 'system',
      });

      expect(mockPrisma.order.updateMany).toHaveBeenCalledTimes(1);
      expect(decision).toMatchObject({ status: 'PROCESSING', paymentStatus: 'PAID', changed: false });
    });
  });

  describe('markRefunded', () => {
    it('writes the refunded state with the state it read as its own predicate', async () => {
      mockPrisma.order.findUnique.mockResolvedValue(makeCreatedOrder({ status: 'PROCESSING', paymentStatus: 'PAID' }));
      mockPrisma.order.updateMany.mockResolvedValue({ count: 1 });

      const result = await OrderService.markRefunded(mockPrisma as any, {
        orderId: 'order-1', actorId: 'admin-1',
      });

      expect(mockPrisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', status: 'PROCESSING', paymentStatus: 'PAID' },
        data: { status: 'REFUNDED', paymentStatus: 'REFUNDED' },
      });
      expect(result).toMatchObject({ status: 'REFUNDED', paymentStatus: 'REFUNDED' });
    });

    it('does not refund an order whose state changed under the writer', async () => {
      mockPrisma.order.findUnique
        .mockResolvedValueOnce(makeCreatedOrder({ status: 'PROCESSING', paymentStatus: 'PAID' }))
        .mockResolvedValueOnce(makeCreatedOrder({ status: 'REFUNDED', paymentStatus: 'REFUNDED' }));
      mockPrisma.order.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        OrderService.markRefunded(mockPrisma as any, { orderId: 'order-1', actorId: 'admin-1' })
      ).rejects.toMatchObject({ code: 'INVALID_ORDER_TRANSITION' });

      expect(mockPrisma.order.updateMany).toHaveBeenCalledTimes(1);
    });
  });

  describe('cancelOrderByAdmin', () => {
    it('locks the order and writes the cancellation with the state it read as its own predicate', async () => {
      mockPrisma.order.findUnique.mockResolvedValue(makeCreatedOrder({ status: 'PENDING', paymentStatus: 'PENDING' }));
      mockPrisma.order.updateMany.mockResolvedValue({ count: 1 });

      await OrderService.cancelOrderByAdmin(mockPrisma as any, {
        orderId: 'order-1', cancelReason: 'Admin request',
      });

      // The state machine takes the order row lock itself, so every caller
      // is safe.
      expect(mockPrisma.$queryRaw).toHaveBeenCalled();
      expect(mockPrisma.order.updateMany).toHaveBeenCalledWith({
        where: { id: 'order-1', status: 'PENDING', paymentStatus: 'PENDING' },
        data: { status: 'CANCELLED', cancelReason: 'Admin request', cancelledAt: expect.any(Date) },
      });
    });

    it('does not cancel an order whose state changed under the writer', async () => {
      mockPrisma.order.findUnique
        .mockResolvedValueOnce(makeCreatedOrder({ status: 'PENDING', paymentStatus: 'PENDING' }))
        .mockResolvedValueOnce(makeCreatedOrder({ status: 'SHIPPED', paymentStatus: 'PENDING' }));
      mockPrisma.order.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        OrderService.cancelOrderByAdmin(mockPrisma as any, { orderId: 'order-1', cancelReason: 'Admin request' })
      ).rejects.toMatchObject({ code: 'INVALID_ORDER_TRANSITION' });

      expect(mockPrisma.order.updateMany).toHaveBeenCalledTimes(1);
      expect(mockPrisma.order.update).not.toHaveBeenCalled();
    });
  });
});
