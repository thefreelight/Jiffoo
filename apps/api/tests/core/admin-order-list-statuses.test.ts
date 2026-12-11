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
const GROUP = { statuses: 'COMPLETED,DELIVERED' };

describe('AdminOrderService.getOrders — a group of statuses', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.getOrderList.mockResolvedValue(null);
    mocks.setOrderList.mockResolvedValue(true);
    mocks.findMany.mockResolvedValue([]);
    mocks.count.mockResolvedValue(0);
  });

  it('reads the orders in any of the group\u2019s statuses, and counts over the same ones', async () => {
    await AdminOrderService.getOrders(1, 10, undefined, 'alice', STORE, null, ['COMPLETED', 'DELIVERED']);

    expect(mocks.findMany).toHaveBeenCalledTimes(1);
    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({ status: { in: ['COMPLETED', 'DELIVERED'] }, storeId: STORE });
    // The count is taken over the same orders as the page, or the last page number is wrong.
    expect(mocks.count.mock.calls[0][0].where).toMatchObject({ status: { in: ['COMPLETED', 'DELIVERED'] }, storeId: STORE });
  });

  it('carries the group in the cache key, on the way out and on the way in, apart from the order its names came in', async () => {
    await AdminOrderService.getOrders(1, 10, undefined, undefined, STORE, null, ['DELIVERED', 'COMPLETED']);

    expect(mocks.getOrderList).toHaveBeenCalledWith(1, 10, { status: undefined, search: undefined, storeId: STORE, ...GROUP });
    expect(mocks.setOrderList).toHaveBeenCalledWith(1, 10, expect.anything(), { status: undefined, search: undefined, ...GROUP }, 30);
  });

  it('leaves the query and the key alone when no group was asked for', async () => {
    await AdminOrderService.getOrders(1, 10, 'PAID', undefined, STORE, null, null);

    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({ status: 'PAID' });
    expect(mocks.getOrderList).toHaveBeenCalledWith(1, 10, { status: 'PAID', search: undefined, storeId: STORE });
    expect(mocks.setOrderList).toHaveBeenCalledWith(1, 10, expect.anything(), { status: 'PAID', search: undefined }, 30);
  });

  it('keeps a single status ahead of a group when both reach it', async () => {
    // The route refuses the two together; the service itself must still read one of them, not both.
    await AdminOrderService.getOrders(1, 10, 'PAID', undefined, STORE, null, ['COMPLETED', 'DELIVERED']);

    expect(mocks.findMany.mock.calls[0][0].where).toMatchObject({ status: 'PAID' });
  });

  it('returns the page found for its group as it is, without reading the orders again', async () => {
    // Why the group belongs in the key: a page that is found is the answer, so two groups that
    // share a key would be shown each other's orders.
    const cached = { items: [{ id: 'o-cached' }], page: 1, limit: 10, total: 1, totalPages: 1 };
    mocks.getOrderList.mockResolvedValue(cached);

    expect(await AdminOrderService.getOrders(1, 10, undefined, undefined, STORE, null, ['COMPLETED', 'DELIVERED'])).toBe(cached);
    expect(mocks.findMany).not.toHaveBeenCalled();
  });
});
