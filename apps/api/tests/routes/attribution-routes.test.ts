import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
vi.mock('@/config/env', () => ({ env: { JWT_SECRET: 'route-test-secret', STOREFRONT_URL: 'https://shop.example' } }));
import { attributionRoutes } from '@/core/attribution/routes';

describe('Attribution capture route', () => {
  it('enforces origin and bounded public codes while unavailable providers degrade safely', async () => {
    const app = Fastify();
    const snapshot = vi.fn().mockResolvedValue([]);
    await app.register(attributionRoutes, { prefix: '/attribution', attributionProvider: { snapshot, invoke: vi.fn(), lock: vi.fn() } });
    try {
      const rejected = await app.inject({ method: 'POST', url: '/attribution/referrals/capture', headers: { origin: 'https://attacker.example' }, payload: { code: 'public-code' } });
      expect(rejected.statusCode).toBe(403);
      expect(snapshot).not.toHaveBeenCalled();
      const unavailable = await app.inject({ method: 'POST', url: '/attribution/referrals/capture', headers: { origin: 'https://shop.example' }, payload: { code: 'public-code' } });
      expect(unavailable.statusCode).toBe(200);
      expect(unavailable.json()).toEqual({ success: true, data: null });
      expect(unavailable.headers['cache-control']).toBe('no-store');
      const oversized = await app.inject({ method: 'POST', url: '/attribution/referrals/capture', headers: { origin: 'https://shop.example' }, payload: { code: 'x'.repeat(129) } });
      expect(oversized.statusCode).toBe(400);
      expect(oversized.json()).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR' } });
    } finally { await app.close(); }
  });
});
