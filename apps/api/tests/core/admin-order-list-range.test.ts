import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  count: vi.fn(),
  getOrderList: vi.fn(),
  setOrderList: vi.fn(),
}));

vi.mock('@/config/database', () => ({
  prisma: {
    order: { findMany: mocks.findMany, count: mocks.count },
  },
}));

vi.mock('@/core/cache/service', () => ({
  CacheService: { getOrderList: mocks.getOrderList, setOrderList: mocks.setOrderList },
}));

vi.mock('@/core/admin/system-settings/service', () => ({
  systemSettingsService: { getShopCurrency: vi.fn(async () => 'USD') },
}));

vi.mock('@/core/external-orders/service', () => ({ ExternalOrderService: {} }));
vi.mock('@/core/inventory/service', () => ({ InventoryService: {} }));
vi.mock('@/infra/outbox', () => ({ OutboxService: {} }));

const { AdminOrderService } = await import('@/core/admin/order-management/service');

const STORE = 'store-1';
const RANGE = { createdFrom: '2026-12-01T00:00:00.000Z', createdTo: '2026-12-31T23:59:59.999Z' };
const BOUNDS = { gte: new Date(RANGE.createdFrom), lte: new Date(RANGE.createdTo) };

describe('AdminOrderService.getOrders — the creation-time range', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.getOrderList.mockResolvedValue(null);
    mocks.setOrderList.mockResolvedValue(true);
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);
  });

  it('reads the orders created between the two bounds, both included', async () => {
    await AdminOrderService.getOrders(1, 10, 'PAID', 'alice', STORE, RANGE);

    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({ status: 'PAID', storeId: STORE, createdAt: BOUNDS });
    // The count is taken over the same orders as the page, or the last page number is wrong.
    expect(mocks.count.mock.calls[0][0].where).toMatchObject({ status: 'PAID', storeId: STORE, createdAt: BOUNDS });
  });

  it('carries the two bounds in the cache key, on the way out and on the way in', async () => {
    await AdminOrderService.getOrders(2, 5, undefined, undefined, STORE, RANGE);

    expect(mocks.getOrderList).toHaveBeenCalledWith(2, 5, { status: undefined, search: undefined, storeId: STORE, ...RANGE });
    expect(mocks.setOrderList).toHaveBeenCalledWith(2, 5, expect.anything(), { status: undefined, search: undefined, ...RANGE }, 30);
  });

  it('leaves the query and the key alone when no range was asked for', async () => {
    await AdminOrderService.getOrders(1, 10, 'PAID', undefined, STORE, null);

    expect(mocks.findMany.mock.calls[0][0].where).not.toHaveProperty('createdAt');
    expect(mocks.getOrderList).toHaveBeenCalledWith(1, 10, { status: 'PAID', search: undefined, storeId: STORE });
    expect(mocks.setOrderList).toHaveBeenCalledWith(1, 10, expect.anything(), { status: 'PAID', search: undefined }, 30);
  });

  it('returns the page found for its range as it is, without reading the orders again', async () => {
    // Why the bounds belong in the key: a page that is found is the answer, so two ranges that
    // share a key would be shown each other's orders.
    const cached = { items: [{ id: 'o-cached' }], page: 1, limit: 10, total: 1, totalPages: 1 };
    mocks.getOrderList.mockResolvedValue(cached);

    expect(await AdminOrderService.getOrders(1, 10, undefined, undefined, STORE, RANGE)).toBe(cached);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
});
