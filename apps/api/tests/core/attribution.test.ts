import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ providers: vi.fn(), call: vi.fn(), lock: vi.fn() }));
vi.mock('@/config/env', () => ({ env: { JWT_SECRET: 'attribution-test-secret' } }));
vi.mock('@/core/extensions/registry', () => ({ snapshotAttributionProviders: state.providers }));
vi.mock('@/core/extensions/runtime/plugin-runtime', () => ({ callContract: state.call }));
import { createAttributionService } from '@/core/attribution/service';
const { captureAttribution, orderAttribution } = createAttributionService({ snapshot: state.providers, invoke: state.call, lock: state.lock });

const provider = { installationId: 'installation', pluginSlug: 'referrals', generation: '1' };
const transaction = { $queryRaw: vi.fn().mockResolvedValue([]) };
beforeEach(() => { vi.clearAllMocks(); state.providers.mockResolvedValue([provider]); state.lock.mockResolvedValue(true); state.call.mockResolvedValue({ outcome: 'attributed', reference: 'trusted-reference', expiresAt: new Date(Date.now() + 60000).toISOString() }); });
describe('Trusted order attribution', () => {
  it('accepts signed live captures and rejects tampering without blocking checkout', async () => {
    const captured = await captureAttribution('referrals', 'public-code');
    expect(captured).not.toBeNull();
    expect(await orderAttribution(captured!.token, transaction as never)).toMatchObject({ installationId: 'installation', reference: 'trusted-reference' });
    expect(await orderAttribution(captured!.token + 'tampered', transaction as never)).toBeNull();
    expect(await orderAttribution(undefined, transaction as never)).toBeNull();
  });
  it('drops disabled or changed providers and never trusts unsigned previous references', async () => {
    const captured = await captureAttribution('referrals', 'code', 'forged.previous');
    expect(state.call).toHaveBeenCalledWith('referrals', 'resolve', { code: 'code', customerId: null, previousReference: null });
    state.providers.mockResolvedValue([]);
    state.lock.mockResolvedValue(false);
    expect(await orderAttribution(captured!.token, transaction as never)).toBeNull();
  });
  it('preserves earlier capture when an invalid referral is ignored', async () => {
    state.call.mockResolvedValue({ outcome: 'ignored' });
    expect(await captureAttribution('referrals', 'invalid-code')).toBeNull();
  });
  it('refuses unbounded expiration and provider failures', async () => {
    state.call.mockResolvedValue({ outcome: 'attributed', reference: 'reference', expiresAt: new Date(Date.now() + 400 * 86400000).toISOString() });
    expect(await captureAttribution('referrals', 'code')).toBeNull();
    state.call.mockRejectedValue(new Error('unavailable'));
    expect(await captureAttribution('referrals', 'code')).toBeNull();
  });
});
