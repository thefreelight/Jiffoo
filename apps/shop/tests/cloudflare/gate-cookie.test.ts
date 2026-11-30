import { afterEach, describe, expect, it, vi } from 'vitest';
import { accessTicket } from '@/lib/cloudflare/private-storefront';

/**
 * The storefront's server code reads a theme's feed from the storefront's own address; behind
 * the passphrase gate that read carries the gate's cookie, made from the worker's binding.
 */

const worker = vi.hoisted(() => ({ env: {} as Record<string, unknown>, outside: false }));

vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: () => {
    if (worker.outside) throw new Error('No Cloudflare context. Are you testing outside of workers?');
    return { env: worker.env };
  },
}));

afterEach(() => {
  worker.env = {};
  worker.outside = false;
  vi.resetModules();
});

async function header() {
  const { gateCookieHeader } = await import('@/lib/cloudflare/gate-cookie');
  return gateCookieHeader();
}

describe('the cookie with which the storefront reads from its own address', () => {
  it('is the gate’s cookie when the storefront is behind a passphrase bound from the Secrets Store', async () => {
    worker.env = { SHOP_ACCESS_PASSWORD: { get: async () => 'river-lantern-otter-42' } };
    expect(await header()).toEqual({ cookie: `shop_access=${await accessTicket('river-lantern-otter-42')}` });
  });

  it('is the same for a passphrase set as a plain variable', async () => {
    worker.env = { SHOP_ACCESS_PASSWORD: 'another-passphrase' };
    expect(await header()).toEqual({ cookie: `shop_access=${await accessTicket('another-passphrase')}` });
  });

  it('is nothing when the storefront is public', async () => {
    worker.env = {};
    expect(await header()).toEqual({});
    worker.env = { SHOP_ACCESS_PASSWORD: { get: async () => '' } };
    expect(await header()).toEqual({});
  });

  it('is nothing outside the worker, and the storefront does not fail for it', async () => {
    worker.outside = true;
    expect(await header()).toEqual({});
  });

  it('is read once and then remembered', async () => {
    let reads = 0;
    worker.env = { SHOP_ACCESS_PASSWORD: { get: async () => { reads += 1; return 'river-lantern-otter-42'; } } };
    const first = await header();
    expect(await header()).toBe(first);
    expect(reads).toBe(1);
  });
});
