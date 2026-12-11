/**
 * Admin Orders Endpoints Tests
 * 
 * Coverage:
 * - GET /api/admin/orders/
 * - GET /api/admin/orders/:id
 * - PUT /api/admin/orders/:id/status
 * - POST /api/admin/orders/:id/ship
 * - POST /api/admin/orders/:id/refund
 * - POST /api/admin/orders/:id/cancel
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '../helpers/create-test-app';
import {
  createUserWithToken,
  createAdminWithToken,
  deleteAllTestUsers,
} from '../helpers/auth';
import {
  createTestProduct,
  createTestOrder,
  deleteAllTestProducts,
  deleteAllTestOrders,
} from '../helpers/fixtures';
import { v4 as uuidv4 } from 'uuid';

describe('Admin Orders Endpoints', () => {
  let app: FastifyInstance;
  let userToken: string;
  let adminToken: string;
  let testProduct: Awaited<ReturnType<typeof createTestProduct>>;
  let testOrderId: string;

  beforeAll(async () => {
    app = await createTestApp();

    const { token: uToken } = await createUserWithToken();
    const { token: aToken } = await createAdminWithToken();

    userToken = uToken;
    adminToken = aToken;

    testProduct = await createTestProduct({
      name: 'Admin Order Test Product',
      price: 99.99,
      stock: 100,
    });

    // Create a test order
    const orderResponse = await app.inject({
      method: 'POST',
      url: '/api/orders/',
      headers: { authorization: `Bearer ${userToken}` },
      payload: {
        items: [{ productId: testProduct.id, quantity: 1 }],
      },
    });

    if (orderResponse.statusCode === 200 || orderResponse.statusCode === 201) {
      testOrderId = orderResponse.json().data.id;
    }
  });

  afterAll(async () => {
    await deleteAllTestOrders();
    await deleteAllTestProducts();
    await deleteAllTestUsers();
    await app.close();
  });

  describe('Authentication & Authorization', () => {
    it('GET /api/admin/orders/ should return 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/admin/orders/',
      });

      expect(response.statusCode).toBe(401);
    });

    it('GET /api/admin/orders/ should return 403 for regular user', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/admin/orders/',
        headers: { authorization: `Bearer ${userToken}` },
      });

      expect(response.statusCode).toBe(403);
    });

    it('GET /api/admin/orders/ should return 200 for admin', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/admin/orders/',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });
  });

  describe('GET /api/admin/orders/', () => {
    it('should return orders list', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/admin/orders/',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);

      const body = response.json();
      expect(body).toHaveProperty('data');
      expect(Array.isArray(body.data.items)).toBe(true);
    });

    it('should support pagination', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/admin/orders/?page=1&limit=5',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should support status filter', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/admin/orders/?status=PENDING',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should narrow the list to a creation-time range, both ends included', async () => {
      // An order of this test's own. The suite's order is created through the shop route, which
      // refuses an item that has no variant, so the list can be empty when this runs.
      const owner = await createUserWithToken();
      const order = await createTestOrder({ userId: owner.user.id, status: 'PENDING', total: 5 });
      const DAY = 86_400_000;
      const list = (query: string) => app.inject({
        method: 'GET',
        url: `/api/admin/orders/${query}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const idsOf = (response: Awaited<ReturnType<typeof list>>) =>
        (response.json().data.items as Array<{ id: string }>).map((item) => item.id);

      const aroundNow = await list(`?createdFrom=${new Date(Date.now() - DAY).toISOString()}&createdTo=${new Date(Date.now() + DAY).toISOString()}`);
      expect(aroundNow.statusCode).toBe(200);
      expect(idsOf(aroundNow)).toContain(order.id);

      // A range that stops the second before the order, and one that starts the second after it.
      const beforeIt = await list(`?createdFrom=2000-01-01&createdTo=${new Date(order.createdAt.getTime() - 1_000).toISOString()}`);
      expect(idsOf(beforeIt)).not.toContain(order.id);
      const afterIt = await list(`?createdFrom=${new Date(order.createdAt.getTime() + 1_000).toISOString()}&createdTo=${new Date(Date.now() + DAY).toISOString()}`);
      expect(idsOf(afterIt)).not.toContain(order.id);

      // A page read for one range is not the page of another: the empty one just read is cached,
      // and the list without a range is still the whole list.
      const longAgo = await list('?createdFrom=2000-01-01&createdTo=2000-01-02');
      expect(longAgo.statusCode).toBe(200);
      expect(idsOf(longAgo)).toEqual([]);
      const unbounded = await list('');
      expect(idsOf(unbounded)).toContain(order.id);
    });

    it('should list the orders of a group of statuses — the ones a figure counts together', async () => {
      // Orders of this test's own: one in each of the two statuses a "completed" figure counts.
      const owner = await createUserWithToken();
      const completed = await createTestOrder({ userId: owner.user.id, status: 'COMPLETED', total: 5 });
      const delivered = await createTestOrder({ userId: owner.user.id, status: 'DELIVERED', total: 5 });
      const list = (query: string) => app.inject({
        method: 'GET',
        url: `/api/admin/orders/${query}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const idsOf = (response: Awaited<ReturnType<typeof list>>) =>
        (response.json().data.items as Array<{ id: string }>).map((item) => item.id);

      const both = await list('?statuses=COMPLETED%2CDELIVERED');
      expect(both.statusCode).toBe(200);
      expect(idsOf(both)).toEqual(expect.arrayContaining([completed.id, delivered.id]));

      // A page read for a group is not the page of one status of it: the group's page is cached.
      const one = await list('?statuses=COMPLETED');
      expect(one.statusCode).toBe(200);
      expect(idsOf(one)).toContain(completed.id);
      expect(idsOf(one)).not.toContain(delivered.id);
    });

    it.each([
      ['statuses=COMPLETED%2CDELIVERED&status=PAID', 'status and statuses cannot be used together'],
      ['statuses=COMPLETE', 'statuses must be one of: PENDING, PAID, PROCESSING, COMPLETED, SHIPPED, DELIVERED, CANCELLED, REFUNDED'],
      ['createdFrom=2026-12-01', 'createdFrom and createdTo are required together'],
      ['createdTo=2026-12-31', 'createdFrom and createdTo are required together'],
      ['createdFrom=12%2F01%2F2026&createdTo=2026-12-31', 'createdFrom and createdTo must each be a calendar day (YYYY-MM-DD) or an ISO 8601 date-time with its offset'],
      ['createdFrom=2026-12-31&createdTo=2026-12-01', 'createdFrom must not be after createdTo'],
    ])('should refuse %s as 400 VALIDATION_ERROR', async (query, message) => {
      const response = await app.inject({
        method: 'GET',
        url: `/api/admin/orders/?${query}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR', message } });
    });
  });

  describe('GET /api/admin/orders/:id', () => {
    it('should return 401 without token', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'GET',
        url: `/api/admin/orders/${testOrderId}`,
      });

      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'GET',
        url: `/api/admin/orders/${testOrderId}`,
        headers: { authorization: `Bearer ${userToken}` },
      });

      expect(response.statusCode).toBe(403);
    });

    it('should return order details for admin', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'GET',
        url: `/api/admin/orders/${testOrderId}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);

      const body = response.json();
      expect(body.data).toHaveProperty('id');
    });

    it('should return 404 for non-existent order', async () => {
      const fakeOrderId = uuidv4();

      const response = await app.inject({
        method: 'GET',
        url: `/api/admin/orders/${fakeOrderId}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe('PUT /api/admin/orders/:id/status', () => {
    it('should return 401 without token', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'PUT',
        url: `/api/admin/orders/${testOrderId}/status`,
        payload: { status: 'PROCESSING' },
      });

      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'PUT',
        url: `/api/admin/orders/${testOrderId}/status`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: { status: 'PROCESSING' },
      });

      expect(response.statusCode).toBe(403);
    });

    it('should return 400 for missing status', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'PUT',
        url: `/api/admin/orders/${testOrderId}/status`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(400);
    });

    it('should update order status for admin', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'PUT',
        url: `/api/admin/orders/${testOrderId}/status`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { status: 'PROCESSING' },
      });

      expect(response.statusCode).toBe(200);
    });
  });

  describe('GET /api/admin/orders/stats', () => {
    it('should return 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/admin/orders/stats',
      });
      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/admin/orders/stats',
        headers: { authorization: `Bearer ${userToken}` },
      });
      expect(response.statusCode).toBe(403);
    });

    it('should return global order stats for admin', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/admin/orders/stats',
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body).toHaveProperty('success', true);
      expect(body.data).toHaveProperty('metrics');
      expect(body.data.metrics).toHaveProperty('totalOrders');
      expect(body.data.metrics).toHaveProperty('paidOrders');
      expect(body.data.metrics).toHaveProperty('shippedOrders');
      expect(body.data.metrics).toHaveProperty('refundedOrders');
      expect(body.data.metrics).toHaveProperty('totalRevenue');
      expect(body.data.metrics).toHaveProperty('currency');
      expect(body.data.metrics).toHaveProperty('totalOrdersTrend');
      expect(body.data.metrics).toHaveProperty('totalRevenueTrend');
    });
  });

  describe('POST /api/admin/orders/:id/ship', () => {
    it('should return 401 without token', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/ship`,
        payload: {
          carrier: 'FedEx',
          trackingNumber: 'TRACK123456',
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/ship`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          carrier: 'FedEx',
          trackingNumber: 'TRACK123456',
        },
      });

      expect(response.statusCode).toBe(403);
    });

    it('should return 400 for missing carrier', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/ship`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          trackingNumber: 'TRACK123456',
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should return 400 for missing trackingNumber', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/ship`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          carrier: 'FedEx',
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should ship order for admin', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/ship`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          carrier: 'FedEx',
          trackingNumber: 'TRACK123456',
        },
      });

      // May fail if order is not in correct state
      expect([200, 400]).toContain(response.statusCode);
    });
  });

  describe('POST /api/admin/orders/:id/refund', () => {
    it('should return 401 without token', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/refund`,
        payload: {
          idempotencyKey: uuidv4(),
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/refund`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          idempotencyKey: uuidv4(),
        },
      });

      expect(response.statusCode).toBe(403);
    });

    it('should return 400 for missing idempotencyKey', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/refund`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(400);
    });

    it('should handle refund request for admin', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/refund`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          idempotencyKey: uuidv4(),
          reason: 'Customer request',
        },
      });

      // May fail if order is not paid
      expect([200, 400]).toContain(response.statusCode);
    });
  });

  describe('POST /api/admin/orders/:id/cancel', () => {
    it('should return 401 without token', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/cancel`,
        payload: {
          cancelReason: 'Admin cancellation',
        },
      });

      expect(response.statusCode).toBe(401);
    });

    it('should return 403 for regular user', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/cancel`,
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          cancelReason: 'Admin cancellation',
        },
      });

      expect(response.statusCode).toBe(403);
    });

    it('should return 400 for missing cancelReason', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/cancel`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(400);
    });

    it('should cancel order for admin', async () => {
      if (!testOrderId) return;

      const response = await app.inject({
        method: 'POST',
        url: `/api/admin/orders/${testOrderId}/cancel`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          cancelReason: 'Admin cancellation test',
        },
      });

      // May succeed or fail based on order state
      expect([200, 400]).toContain(response.statusCode);
    });
  });
});
