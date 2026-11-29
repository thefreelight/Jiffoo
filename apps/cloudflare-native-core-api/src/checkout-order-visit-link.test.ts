import { beforeEach, describe, expect, it, vi } from 'vitest';

// Where an order is created, the core also ties it to the visit that placed it
// (for traffic reports). The tie is a fact beside the order: it is asked for
// once the order exists, with the request and the new order's id, and never
// stands in the order's way.
const { authenticateNativeUser, linkOrderToVisit } = vi.hoisted(() => ({
  authenticateNativeUser: vi.fn(),
  linkOrderToVisit: vi.fn(),
}));
vi.mock('./auth', () => ({
  authenticateNativeUser,
  getNativeJwtSecret: vi.fn(),
  createNativeSession: vi.fn(),
  tryNativeAuth: vi.fn(),
}));
vi.mock('./plugin-settings', () => ({
  getNativeStripeSecret: vi.fn(),
  getNativePluginConfig: vi.fn(),
  getNativePluginSecret: vi.fn(),
}));
vi.mock('./bokmoo-promotions', () => ({ resolveActivePromotion: vi.fn(async () => null) }));
vi.mock('./native-wallet', () => ({ settleNativeWalletCheckout: vi.fn() }));
vi.mock('./traffic', () => ({ linkOrderToVisit }));

import { tryNativeCheckout } from './checkout';

const USER = { id: 'user-7', email: 'shopper@example.com', username: 'shopper', role: 'USER' };
const CARD = {
  id: 'odoo-product-6', name: 'Bokmoo Card V1', productKind: 'digital', currency: 'USD', stock: 94,
  variants: [{ id: 'odoo-variant-6', salePrice: 20, isActive: true }],
};

function checkoutDb(options: { batchFails?: boolean } = {}) {
  let batches = 0;
  const db = {
    prepare: (sql: string) => ({
      bind: (..._values: unknown[]) => ({
        first: async () => (sql.includes('native_order_number_sequences') ? { seq: ++batches } : null),
        run: async () => ({ success: true }),
      }),
      first: async () => null,
      run: async () => ({ success: true }),
    }),
    batch: async () => {
      if (options.batchFails) throw new Error('UNIQUE constraint failed');
      return [];
    },
  };
  return db;
}

async function placeOrder(db: ReturnType<typeof checkoutDb>) {
  const request = new Request('https://api.example/api/v1/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Macintosh) Chrome/126.0' },
    body: JSON.stringify({ items: [{ productId: CARD.id, variantId: 'odoo-variant-6', quantity: 1 }] }),
  });
  const env = { DB: db as never, NATIVE_CHECKOUT_ENABLED: 'true' };
  const response = await tryNativeCheckout(request, env as never, () => Promise.resolve(CARD));
  const payload = response ? await (response as Response).json() : { data: null };
  return { response, payload, request, env };
}

beforeEach(() => {
  authenticateNativeUser.mockReset();
  authenticateNativeUser.mockResolvedValue(USER);
  linkOrderToVisit.mockReset();
  linkOrderToVisit.mockResolvedValue(undefined);
});

describe('an order is tied to the visit that placed it', () => {
  it('asks for the tie once the order exists, with the request, the environment and the new order', async () => {
    const { response, payload, request, env } = await placeOrder(checkoutDb());
    expect(response?.status).toBe(201);
    expect(linkOrderToVisit).toHaveBeenCalledTimes(1);
    expect(linkOrderToVisit).toHaveBeenCalledWith(request, env, payload.data.id);
  });

  it('asks for nothing when the order could not be written', async () => {
    const { response } = await placeOrder(checkoutDb({ batchFails: true }));
    expect(response?.status).toBe(409);
    expect(linkOrderToVisit).not.toHaveBeenCalled();
  });

  it('creates the order even when tying it fails', async () => {
    linkOrderToVisit.mockRejectedValue(new Error('database is closed'));
    const { response } = await placeOrder(checkoutDb());
    expect(response?.status).toBe(201);
  });
});
