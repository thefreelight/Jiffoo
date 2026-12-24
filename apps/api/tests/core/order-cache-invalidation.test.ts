import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { redisCache } from '@/core/cache/redis';
import { CacheService } from '@/core/cache/service';

/** Connects the cache client when it is not connected yet. */
async function connectCache(): Promise<void> {
  if (!redisCache.getConnectionStatus()) await redisCache.connect();
}

/** Waits until a condition of the cache holds. */
async function waitFor(check: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await check()) return;
    if (Date.now() >= deadline) throw new Error('The condition of the cache was not met in time');
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

afterEach(async () => {
  await connectCache();
});

describe('Catalog stock cache invalidation', () => {
  it('rejects a stale cache fill after a stock commit without invalidating unrelated products', async () => {
    await connectCache();
    const a = randomUUID(), b = randomUUID();
    const before = (await CacheService.catalogStockSnapshot())!;
    const keys = [a, b, 'membership'].map(id => `test:catalog-stock:${a}:${id}`);
    try {
      await CacheService.writeCatalogStock(keys[1], before.clock, [b], { stock: 9 }, 20);
      await CacheService.writeCatalogStock(keys[2], before.clock, [], { items: [] }, 20);
      await CacheService.invalidateCatalogStock([{ productId: a, membershipChanged: true }]);
      // A database read that started before the commit finishes its cache write after it.
      await CacheService.writeCatalogStock(keys[0], before.clock, [a], { stock: 1 }, 20);
      const after = (await CacheService.catalogStockSnapshot())!;
      expect(after.product).toBe(before.product);
      expect(await CacheService.readCatalogStock(keys[0], after.clock)).toBeNull();
      expect(await CacheService.readCatalogStock(keys[1], after.clock)).toEqual({ stock: 9 });
      expect(await CacheService.readCatalogStock(keys[2], after.clock, before.membership)).toBeNull();
    } finally {
      await Promise.all(keys.map(key => CacheService.delete(key)));
    }
  });

  it('advances the stock recovery generation after a missed invalidation', async () => {
    await connectCache();
    const before = (await CacheService.catalogStockSnapshot())!;
    await redisCache.disconnect();
    await CacheService.invalidateCatalogStock([{ productId: randomUUID(), membershipChanged: false }]);
    await redisCache.connect();
    await waitFor(async () => ((await CacheService.catalogStockSnapshot())?.recovery ?? 0) > before.recovery);
    expect((await CacheService.catalogStockSnapshot())?.product).toBe(before.product);
  });
});

describe('The invalidation of the cached order lists', () => {
  it('completes the invalidation that was lost while the cache was unreachable', async () => {
    await connectCache();

    // A list of the order cache that a reader would find stale.
    const stale = `order:list:stale-${randomUUID()}`;
    await redisCache.set(stale, { items: [] }, 600);
    expect(await redisCache.get(stale)).not.toBeNull();

    // The cache becomes unreachable: the bump fails and the invalidation
    // cannot run.
    await redisCache.disconnect();
    const version = await CacheService.incrementOrderVersion({ scope: 'test', reference: 'stale-window' });
    expect(version).toBeNull();

    // The cache is reachable again: the deferred invalidation runs and the
    // stale list is gone.
    await redisCache.connect();
    await waitFor(async () => (await redisCache.get(stale)) === null);
    expect(await redisCache.get(stale)).toBeNull();
  });

  it('bounds the staleness of a cached order list with a time to live of two minutes', async () => {
    await connectCache();
    const set = vi.spyOn(redisCache, 'set');
    try {
      await CacheService.setOrderList(1, 20, { items: [], page: 1, limit: 20, total: 0, totalPages: 0 }, { status: undefined });
      // The time to live is the upper bound of the staleness a reader can
      // see when a write lost its bump.
      expect(set.mock.calls[0][2]).toBe(120);
    } finally {
      set.mockRestore();
    }
  });
});
