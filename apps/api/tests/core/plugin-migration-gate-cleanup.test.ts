import { beforeEach, expect, it, vi } from 'vitest';
import { withPluginMigrationGate } from '@/core/extensions/runtime/plugin-migration-gate';

const mocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  release: vi.fn(),
  remember: vi.fn(),
  transaction: vi.fn(),
}));
vi.mock('@/config/database', () => ({ prisma: { $transaction: mocks.transaction } }));
vi.mock('@/utils/api-errors', () => ({ ApiError: Error }));
vi.mock('@/infra/core-process', () => ({ ensureCoreProcess: async () => 'boot' }));
vi.mock('@/core/storage/plugin-operation-lease', () => ({
  insertPluginOperationLease: mocks.acquire,
  releasePluginOperationLeaseWith: mocks.release,
}));
vi.mock('@/core/storage/completed-plugin-markers', () => ({ rememberCompletedPluginMarker: mocks.remember }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.transaction.mockImplementation(async work => work({
    $queryRaw: async () => [],
    pluginMigrationOperation: { findFirst: async () => null },
    pluginNamespace: { findUnique: async () => null },
  }));
  mocks.release.mockResolvedValue(1);
});

function expectCleanupWasQueued() {
  const [{ slug, token, ownerBootNonce }] = mocks.remember.mock.calls[0];
  expect(mocks.acquire.mock.calls[0][1]).toMatchObject({ slug, token, ownerBootNonce });
  expect(mocks.release.mock.calls[0].slice(1)).toEqual([slug, token, ownerBootNonce]);
  expect(mocks.remember).toHaveBeenCalledTimes(1);
}

it('preserves the original provider error when lease cleanup also fails', async () => {
  const original = new Error('Plugin invocation failed');
  mocks.release.mockRejectedValue(new Error('Lease cleanup failed'));
  await expect(withPluginMigrationGate('fixture', async () => { throw original; })).rejects.toBe(original);
  expectCleanupWasQueued();
});

it('still reports cleanup failure when the invocation succeeded', async () => {
  const cleanup = new Error('Lease cleanup failed');
  mocks.release.mockRejectedValue(cleanup);
  await expect(withPluginMigrationGate('fixture', async () => 'result')).rejects.toBe(cleanup);
  expectCleanupWasQueued();
});

it('waits for actual invocation settlement before releasing the marker', async () => {
  let finish!: (result: string) => void;
  const delayed = new Promise<string>(resolve => { finish = resolve; });
  const invoke = vi.fn(() => delayed);
  const result = withPluginMigrationGate('fixture', invoke);
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledOnce());
  expect(mocks.release).not.toHaveBeenCalled();
  finish('result');
  await expect(result).resolves.toBe('result');
  expect(mocks.release).toHaveBeenCalledOnce();
  expect(mocks.remember).not.toHaveBeenCalled();
});
