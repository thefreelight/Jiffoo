import { describe, expect, it, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { orderPlacementStageNames } from '@/core/order/pipeline';
import {
  applyFulfillmentPolicySelection,
  clearFulfillmentPolicies,
  defaultFulfillmentPolicy,
  fulfillmentPolicyFor,
  registerFulfillmentPolicy,
  registeredFulfillmentPolicyTypes,
  UNTRACKED_INVENTORY_QUANTITY,
} from '@/core/shared/fulfillment-policy';
import { CartService } from '@/core/cart/service';
import { CheckoutService } from '@/core/checkout/service';
import { CacheService } from '@/core/cache/service';
import { redisCache } from '@/core/cache/redis';
import { AdminOrderService } from '@/core/admin/order-management/service';
import { syncBuiltinPlugins } from '@/core/admin/extension-installer/builtin-sync';
import { PluginManagementService } from '@/core/admin/plugin-management/service';
import { getDefaultInstance } from '@/core/extensions/registry';
import * as pluginRegistry from '@/core/extensions/registry';
import { prisma } from '@/config/database';
import { createTestApp } from '../helpers/create-test-app';
import { createUserWithToken, deleteAllTestUsers } from '../helpers/auth';
import {
  createTestProduct,
  deleteAllTestCarts,
  deleteAllTestOrders,
  deleteAllTestProducts,
} from '../helpers/fixtures';
import { confirmQuote, purchaseFromItems, quoteFromItems } from '../helpers/purchase';
import { restoreBuiltinRows, snapshotPluginRows } from '../helpers/plugin-db-snapshot';

/** Model a store without tax while retaining its real shipping and payment providers. */
function withoutTaxProvider() {
  const resolve = pluginRegistry.resolveSingleProvider;
  return vi.spyOn(pluginRegistry, 'resolveSingleProvider').mockImplementation((...args) =>
    args[0] === 'tax' ? Promise.resolve(null) : resolve(...args));
}

describe('the order placement pipeline', () => {
  it('exposes its stages in the order they run', () => {
    expect(orderPlacementStageNames()).toEqual([
      'normalize-shipping-address',
      'read-account-identity',
      'read-shop-currency',
      'normalize-idempotency',
      'resolve-idempotent-replay',
      'validate-items-prices-and-stock',
      'resolve-shipping-requirement',
      'price-order',
      'compute-totals',
      'compute-unpaid-expiry',
      'write-order',
      'recover-idempotency-conflict',
    ]);
  });
});

describe('the fulfilment policy', () => {
  const physicalPolicy = {
    requiresShippingAddress: true,
    requiresShippingQuote: true,
    tracksInventory: true,
  };

  it('defaults to the behaviour of a physical product', () => {
    expect(defaultFulfillmentPolicy()).toEqual(physicalPolicy);
    expect(fulfillmentPolicyFor('PHYSICAL')).toEqual(physicalPolicy);
    expect(fulfillmentPolicyFor('PHYSICAL')).toEqual(defaultFulfillmentPolicy());
  });

  it('returns the registered policy of a product type', () => {
    const digitalPolicy = {
      requiresShippingAddress: false,
      requiresShippingQuote: false,
      tracksInventory: false,
    };
    registerFulfillmentPolicy('TEST_DIGITAL', digitalPolicy);

    expect(fulfillmentPolicyFor('TEST_DIGITAL')).toEqual(digitalPolicy);
    expect(registeredFulfillmentPolicyTypes()).toContain('TEST_DIGITAL');
  });

  it('keeps the default policy of the other product types', () => {
    registerFulfillmentPolicy('TEST_SERVICE', {
      requiresShippingAddress: false,
      requiresShippingQuote: false,
      tracksInventory: true,
    });

    expect(fulfillmentPolicyFor('PHYSICAL')).toEqual(physicalPolicy);
    expect(defaultFulfillmentPolicy()).toEqual(physicalPolicy);
  });

  it('rejects an invalid product type', () => {
    expect(() => registerFulfillmentPolicy('', physicalPolicy)).toThrow();
    expect(() => registerFulfillmentPolicy('   ', physicalPolicy)).toThrow();
    expect(() => registerFulfillmentPolicy(null as any, physicalPolicy)).toThrow();
  });

  it('rejects an invalid policy', () => {
    expect(() => registerFulfillmentPolicy('TEST_INVALID', null as any)).toThrow();
    expect(() => registerFulfillmentPolicy('TEST_INVALID', {} as any)).toThrow();
    expect(() => registerFulfillmentPolicy('TEST_INVALID', {
      requiresShippingAddress: true,
    } as any)).toThrow();
    expect(() => registerFulfillmentPolicy('TEST_INVALID', {
      requiresShippingAddress: 'yes',
      requiresShippingQuote: true,
      tracksInventory: true,
    } as any)).toThrow();
  });

  it('drops every registered policy when the registry is reset', () => {
    registerFulfillmentPolicy('TEST_RESET', physicalPolicy);
    expect(registeredFulfillmentPolicyTypes()).toContain('TEST_RESET');

    clearFulfillmentPolicies();

    expect(registeredFulfillmentPolicyTypes()).toEqual([]);
    expect(fulfillmentPolicyFor('TEST_RESET')).toEqual(defaultFulfillmentPolicy());
  });
});

describe('the placement of a replayed request', () => {
  let app: FastifyInstance;
  let userId: string;
  let userToken: string;
  let testProduct: Awaited<ReturnType<typeof createTestProduct>>;
  let testVariantId: string;
  let builtinRows: Awaited<ReturnType<typeof snapshotPluginRows>>;

  // The builtin plugins the placement needs: the shipping provider of the
  // quote, the payment provider and the tax provider.
  const builtinSlugs = ['free-shipping', 'manual-payment', 'zero-tax'];

  const shippingAddress = {
    firstName: 'Pipeline',
    lastName: 'Buyer',
    phone: '+1-555-0102',
    addressLine1: '124 Test St',
    city: 'Test City',
    state: 'CA',
    postalCode: '94016',
    country: 'US',
  };

  async function quoteOrder() {
    const response = await quoteFromItems(app, userToken, {
      items: [{ productId: testProduct.id, variantId: testVariantId, quantity: 1 }],
      shippingAddress,
      shippingOptionId: 'free-shipping:free',
      paymentMethod: 'manual-payment',
    });
    expect(response.statusCode, response.payload).toBe(201);
    return response.json().data;
  }

  beforeAll(async () => {
    // The builtin plugins are shared with the other test files of the shard:
    // their rows are captured before the sync and restored afterwards.
    builtinRows = await snapshotPluginRows(builtinSlugs);
    await syncBuiltinPlugins(path.resolve(process.cwd(), 'builtin-plugins'));
    // The sync only installs a builtin plugin that is missing or changed, so an
    // already installed plugin keeps the enabled state of its default
    // instance. The placement needs an enabled shipping and payment provider,
    // so the default instances are enabled here.
    for (const slug of builtinSlugs) {
      const instance = await getDefaultInstance(slug);
      if (instance && !instance.enabled) {
        await PluginManagementService.updateInstance(instance.id, { enabled: true });
      }
    }
    app = await createTestApp();
    const buyer = await createUserWithToken();
    userId = buyer.user.id;
    userToken = buyer.token;
    testProduct = await createTestProduct({ name: 'Order Pipeline Test Product', price: 79.99, stock: 50 });
    testVariantId = testProduct.variants[0].id;
    // The registry is a process global: the placement runs with the default
    // policy of every product type.
    clearFulfillmentPolicies();
  });

  afterAll(async () => {
    await deleteAllTestOrders();
    await deleteAllTestCarts();
    await deleteAllTestProducts();
    await deleteAllTestUsers();
    // The next test file of the shard must see the builtin rows it left.
    await restoreBuiltinRows(builtinRows, builtinSlugs);
    // The policy registry is a process global: it must not leak either.
    clearFulfillmentPolicies();
    await app.close();
  });

  it('returns the original order for a replayed key and writes nothing twice', async () => {
    const key = randomUUID();
    const quote = await quoteOrder();
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({ where: { id: testVariantId } })).stock;

    const firstResponse = await confirmQuote(app, userToken, quote, key);
    expect(firstResponse.statusCode, firstResponse.payload).toBe(201);
    const created = firstResponse.json().data;
    expect(created.replayed).toBe(false);
    const orderId = created.order.id as string;

    const replayResponse = await confirmQuote(app, userToken, quote, key);
    expect(replayResponse.statusCode, replayResponse.payload).toBe(200);
    const replayed = replayResponse.json().data;
    expect(replayed.replayed).toBe(true);
    expect(replayed.order.id).toBe(orderId);
    expect(replayed.order.orderNumber).toBe(created.order.orderNumber);

    expect(await prisma.order.count({ where: { userId, idempotencyKey: key } })).toBe(1);
    const stockAfter = (await prisma.productVariant.findUniqueOrThrow({ where: { id: testVariantId } })).stock;
    expect(stockAfter).toBe(stockBefore - 1);
    expect(await prisma.eventRecord.count({ where: { type: 'order.created', aggregateId: orderId } })).toBe(1);
  });

  it('bumps the order cache version after the transaction resolved', async () => {
    const key = randomUUID();
    const quote = await quoteOrder();
    let visibleAtBump: unknown = null;
    const bump = vi.spyOn(CacheService, 'incrementOrderVersion').mockImplementation(async () => {
      // The order is committed when the cache is bumped: the write is
      // visible outside the transaction that wrote it, so the bump happens
      // after the transaction resolved.
      visibleAtBump = await prisma.order.findFirst({ where: { userId, idempotencyKey: key } });
      return 1;
    });
    try {
      const placed = await confirmQuote(app, userToken, quote, key);
      expect(placed.statusCode, placed.payload).toBe(201);
      expect(placed.json().data.replayed).toBe(false);
      expect(bump).toHaveBeenCalledTimes(1);
      expect(visibleAtBump).not.toBeNull();

      // A replayed request writes nothing, so it leaves the cache alone.
      const replayed = await confirmQuote(app, userToken, quote, key);
      expect(replayed.statusCode, replayed.payload).toBe(200);
      expect(replayed.json().data.replayed).toBe(true);
      expect(bump).toHaveBeenCalledTimes(1);
    } finally {
      bump.mockRestore();
    }
  });
});

describe('the fulfilment plan of an order', () => {
  let app: FastifyInstance;
  let userId: string;
  let userToken: string;
  let physicalProduct: Awaited<ReturnType<typeof createTestProduct>>;
  let physicalVariantId: string;
  let digitalProduct: Awaited<ReturnType<typeof createTestProduct>>;
  let digitalVariantId: string;
  let builtinRows: Awaited<ReturnType<typeof snapshotPluginRows>>;

  // The builtin plugins the placement needs: the shipping provider of the
  // quote, the payment provider and the tax provider.
  const builtinSlugs = ['free-shipping', 'manual-payment', 'zero-tax'];

  const quoteAddress = {
    country: 'US',
    state: 'CA',
    city: 'Test City',
    postalCode: '94016',
    addressLine1: '124 Test St',
  };

  beforeAll(async () => {
    // The builtin plugins are shared with the other test files of the shard:
    // their rows are captured before the sync and restored afterwards.
    builtinRows = await snapshotPluginRows(builtinSlugs);
    await syncBuiltinPlugins(path.resolve(process.cwd(), 'builtin-plugins'));
    for (const slug of builtinSlugs) {
      const instance = await getDefaultInstance(slug);
      if (instance && !instance.enabled) {
        await PluginManagementService.updateInstance(instance.id, { enabled: true });
      }
    }
    app = await createTestApp();
    const buyer = await createUserWithToken();
    userId = buyer.user.id;
    userToken = buyer.token;
    physicalProduct = await createTestProduct({ name: 'Fulfilment Plan Physical Product', price: 79.99, stock: 50 });
    physicalVariantId = physicalProduct.variants[0].id;
    digitalProduct = await createTestProduct({
      name: 'Fulfilment Plan Digital Product',
      productType: 'digital',
      requiresShipping: false,
      price: 19.99,
      stock: 50,
    });
    digitalVariantId = digitalProduct.variants[0].id;
    // The registry is a process global: the placement runs with the default
    // policy of every product type.
    clearFulfillmentPolicies();
  });

  afterAll(async () => {
    await deleteAllTestOrders();
    await deleteAllTestCarts();
    await deleteAllTestProducts();
    await deleteAllTestUsers();
    // The next test file of the shard must see the builtin rows it left.
    await restoreBuiltinRows(builtinRows, builtinSlugs);
    // The policy registry is a process global: it must not leak either.
    clearFulfillmentPolicies();
    await app.close();
  });

  afterEach(() => {
    // The policy registry is a process global: every test starts with the
    // default policy of every product type.
    clearFulfillmentPolicies();
  });

  it('requires a shipping address for an order of a product that needs shipping', async () => {
    const response = await quoteFromItems(app, userToken, {
      items: [{ productId: physicalProduct.id, variantId: physicalVariantId, quantity: 1 }],
      shippingOptionId: 'free-shipping:free',
      paymentMethod: 'manual-payment',
    });
    expect(response.statusCode, response.payload).toBe(400);
    expect(response.json().error.code).toBe('BAD_REQUEST');
  });

  it('places an order of a registered non shipping product type without an address', async () => {
    applyFulfillmentPolicySelection({ digital: 'digital' });
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({ where: { id: digitalVariantId } })).stock;

    const fixture = {
      items: [{ productId: digitalProduct.id, variantId: digitalVariantId, quantity: 1 }],
      paymentMethod: 'manual-payment',
      idempotencyKey: randomUUID(),
    };

    const tax = withoutTaxProvider();
    let placed;
    try { placed = await purchaseFromItems(app, userToken, fixture); }
    finally { tax.mockRestore(); }

    expect(placed.statusCode, placed.payload).toBe(201);
    expect(placed.json().data).toMatchObject({ shippingAddress: null, shippingMethod: null, totalAmount: 19.99 });
    // The stock of a type that does not track inventory is not decremented.
    const stockAfter = (await prisma.productVariant.findUniqueOrThrow({ where: { id: digitalVariantId } })).stock;
    expect(stockAfter).toBe(stockBefore);
  });

  it('quotes and places a default-policy non-shipping product without saving an empty address', async () => {
    const product = await createTestProduct({ name: 'Default non-shipping product', requiresShipping: false, price: 12, stock: 5 });
    const variantId = product.variants[0].id;
    const tax = withoutTaxProvider();
    try {
      await CartService.clearCart(userId);
      await CartService.addToCart(userId, product.id, 1, variantId);
      expect((await CartService.getCart(userId)).items[0].requiresShipping).toBe(false);
      const quote = await CheckoutService.quote(userId, {});
      expect(quote.shippingOptions).toEqual([]);
      expect(quote.total).toBe('12.00');
      const result = await purchaseFromItems(app, userToken, {
        items: [{ productId: product.id, variantId, quantity: 1 }], paymentMethod: 'manual-payment', idempotencyKey: randomUUID(),
      });
      expect(result.statusCode, result.payload).toBe(201);
      expect(result.json().data).toMatchObject({ shippingAddress: null, shippingMethod: null, totalAmount: 12 });
    } finally {
      tax.mockRestore();
      await CartService.clearCart(userId);
    }
  });

  it('offers no shipping option for a cart of a registered non shipping product type', async () => {
    applyFulfillmentPolicySelection({ digital: 'digital' });
    await CartService.addToCart(userId, digitalProduct.id, 1, digitalVariantId);

    const digitalQuote = await CheckoutService.quote(userId, { shippingAddress: quoteAddress });
    expect(digitalQuote.shippingOptions).toEqual([]);
    // The quote tells the storefront the tax and the total it can rely on,
    // so the expected total of the order matches the tax the order computes.
    expect(digitalQuote.tax).toBe('0.00');
    expect(digitalQuote.total).toBe('19.99');

    // A cart of a normal product keeps the shipping options of the installed
    // shipping plugins.
    clearFulfillmentPolicies();
    await CartService.clearCart(userId);
    await CartService.addToCart(userId, physicalProduct.id, 1, physicalVariantId);

    const normalQuote = await CheckoutService.quote(userId, { shippingAddress: quoteAddress });
    expect(normalQuote.shippingOptions.length).toBeGreaterThan(0);
  });

  it('uses a country-only tax address for a digital order without saving a shipping address', async () => {
    applyFulfillmentPolicySelection({ digital: 'digital' });
    await CartService.clearCart(userId);
    await CartService.addToCart(userId, digitalProduct.id, 1, digitalVariantId);
    const quote = await CheckoutService.quote(userId, { taxAddress: { country: 'US' } });
    expect(quote.total).toBe('19.99');
    const draft = (country: string) => quoteFromItems(app, userToken, {
      items: [{ productId: digitalProduct.id, variantId: digitalVariantId, quantity: 1 }],
      taxAddress: { country }, paymentMethod: 'manual-payment',
    });
    const [original, canonical, changed] = await Promise.all([draft('us'), draft('US'), draft('CA')]);
    for (const issued of [original, canonical, changed]) expect(issued.statusCode, issued.payload).toBe(201);
    const quoted = original.json().data;
    expect(quoted.confirmationDigest).toBe(canonical.json().data.confirmationDigest);
    expect(quoted.confirmationDigest).not.toBe(changed.json().data.confirmationDigest);
    expect(quoted.totals.totalMinor).toBe(changed.json().data.totals.totalMinor);
    const key = randomUUID();
    const placed = await confirmQuote(app, userToken, quoted, key);
    expect(placed.statusCode, placed.payload).toBe(201);
    expect(placed.json().data.order).toMatchObject({ shippingAddress: null, shippingMethod: null });
    const replay = await confirmQuote(app, userToken, quoted, key);
    expect(replay.statusCode, replay.payload).toBe(200);
    expect(replay.json().data).toMatchObject({ replayed: true, order: { id: placed.json().data.order.id } });
    const conflict = await confirmQuote(app, userToken, changed.json().data, key);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json().error.code).toBe('ORDER_IDEMPOTENCY_CONFLICT');
    await CartService.clearCart(userId);
  });

  it('sells a product of a type that does not track its inventory without stock', async () => {
    applyFulfillmentPolicySelection({ digital: 'digital' });
    const stockless = await createTestProduct({
      name: 'Fulfilment Plan Stockless Digital Product',
      productType: 'digital',
      requiresShipping: false,
      price: 9.99,
      stock: 0,
    });
    const stocklessVariantId = stockless.variants[0].id;
    await CartService.clearCart(userId);

    // The line can be added to the cart: the ceiling of a line of a type
    // that does not track its inventory is not the stock of the variant.
    await CartService.addToCart(userId, stockless.id, 1, stocklessVariantId);
    const cart = await CartService.getCart(userId);
    const line = cart.items.find(item => item.variantId === stocklessVariantId);
    expect(line).toBeDefined();
    expect(line!.maxQuantity).toBe(UNTRACKED_INVENTORY_QUANTITY);
    expect(line!.requiresShipping).toBe(false);

    // The order of the line is placed: the line is not rejected for stock,
    // its stock is not decremented and the order needs no address.
    const fixture = {
      items: [{ productId: stockless.id, variantId: stocklessVariantId, quantity: 1 }],
      paymentMethod: 'manual-payment',
      idempotencyKey: randomUUID(),
    };

    const tax = withoutTaxProvider();
    let placed;
    try { placed = await purchaseFromItems(app, userToken, fixture); }
    finally { tax.mockRestore(); }

    expect(placed.statusCode, placed.payload).toBe(201);
    expect(placed.json().data).toMatchObject({ shippingAddress: null, totalAmount: 9.99 });
    const stockAfter = (await prisma.productVariant.findUniqueOrThrow({ where: { id: stocklessVariantId } })).stock;
    expect(stockAfter).toBe(0);
    await CartService.clearCart(userId);
  });

  it('rejects the order of a tracked line that has no stock', async () => {
    const stockless = await createTestProduct({
      name: 'Fulfilment Plan Stockless Physical Product',
      price: 9.99,
      stock: 0,
    });
    const stocklessVariantId = stockless.variants[0].id;

    const response = await quoteFromItems(app, userToken, {
      items: [{ productId: stockless.id, variantId: stocklessVariantId, quantity: 1 }],
      shippingAddress: {
        firstName: 'Pipeline',
        lastName: 'Buyer',
        phone: '+1-555-0102',
        addressLine1: '124 Test St',
        city: 'Test City',
        state: 'CA',
        postalCode: '94016',
        country: 'US',
      },
      shippingOptionId: 'free-shipping:free',
      paymentMethod: 'manual-payment',
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { availableQuantity: 0 } });
  });
});

describe('the admin order list cache', () => {
  it('stores the list under the version it read before the query', async () => {
    // A write that commits while the reader queries bumps the version. The
    // entry the reader stores must land under the version it read, so no
    // reader asks for the pre-write list any more.
    const filters = { status: undefined, search: `cache-version-${randomUUID()}`, paymentStatus: null, paymentReview: null };
    const captured = await CacheService.getOrderVersion();
    await CacheService.incrementOrderVersion();
    const set = vi.spyOn(redisCache, 'set');
    const get = vi.spyOn(redisCache, 'get');
    try {
      await CacheService.setOrderList(1, 20, { items: [], page: 1, limit: 20, total: 0, totalPages: 0 }, filters, 30, captured);
      // The entry is stored under the captured version.
      expect(set.mock.calls[0][0]).toContain(`:v${captured}:`);

      await CacheService.getOrderList(1, 20, filters);
      await CacheService.getOrderList(1, 20, filters, captured);
      // The version every reader asks for now is a different key, so the
      // stored entry is unreachable; only the captured version reaches it.
      expect(get.mock.calls[0][0]).not.toBe(get.mock.calls[1][0]);
      expect(get.mock.calls[1][0]).toBe(set.mock.calls[0][0]);
    } finally {
      set.mockRestore();
      get.mockRestore();
    }
  });

  it('reads and writes the list under one captured cache version', async () => {
    const read = vi.spyOn(CacheService, 'getOrderList');
    const write = vi.spyOn(CacheService, 'setOrderList');
    try {
      await AdminOrderService.getOrders(1, 20, undefined, `cache-version-${randomUUID()}`);
      expect(read).toHaveBeenCalled();
      expect(write).toHaveBeenCalled();
      expect(typeof read.mock.calls[0][3]).toBe('number');
      expect(write.mock.calls[0][5]).toBe(read.mock.calls[0][3]);
    } finally {
      read.mockRestore();
      write.mockRestore();
    }
  });
});
