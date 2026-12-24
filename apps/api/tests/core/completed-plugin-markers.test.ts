import { expect, it, vi } from 'vitest';
import { flushCompletedPluginMarkers, rememberCompletedPluginMarker } from '@/core/storage/completed-plugin-markers';

const database = vi.hoisted(() => ({ deleteMany: vi.fn() }));
vi.mock('@/config/database', () => ({ prisma: { pluginOperationLease: database } }));

it('retries failed deletes with the original lease and owner fence', async () => {
  const first = { slug: 'invocation:first:token-1', token: 'token-1', ownerBootNonce: 'first-boot' };
  const second = { slug: 'invocation:second:token-2', token: 'token-2', ownerBootNonce: 'first-boot' };
  rememberCompletedPluginMarker(first);
  rememberCompletedPluginMarker(second);
  const unavailable = new Error('Database unavailable');
  database.deleteMany.mockRejectedValueOnce(unavailable).mockResolvedValue({ count: 1 });

  await expect(flushCompletedPluginMarkers()).rejects.toBe(unavailable);
  expect(database.deleteMany.mock.calls).toEqual([[{ where: first }]]);

  await flushCompletedPluginMarkers();
  await flushCompletedPluginMarkers();
  expect(database.deleteMany.mock.calls).toEqual([[{ where: first }], [{ where: first }], [{ where: second }]]);
});
