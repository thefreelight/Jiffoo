/**
 * Account Endpoints Tests
 * 
 * Coverage:
 * - GET /api/v1/account/profile - Authenticated users only
 * - PUT /api/v1/account/profile - Authenticated users only
 * 
 * All account endpoints require authentication.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '../helpers/create-test-app';
import { createAdminWithToken, createUserWithToken, deleteAllTestUsers } from '../helpers/auth';
import { validateResponse } from '../helpers/openapi';
import { getTestPrisma } from '../helpers/db';

describe('Account Endpoints', () => {
  let app: FastifyInstance;
  let userToken: string;
  let userId: string;
  let userPassword: string;

  beforeAll(async () => {
    app = await createTestApp();
    const { token, user } = await createUserWithToken({
      username: 'accounttestuser',
    });
    userToken = token;
    userId = user.id;
    userPassword = user.password;
  });

  afterAll(async () => {
    await deleteAllTestUsers();
    await app.close();
  });

  describe('Security - 401 without token', () => {
    it('GET /api/v1/account/profile should return 401 without token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/account/profile',
      });

      expect(response.statusCode).toBe(401);
    });

    it('PUT /api/v1/account/profile should return 401 without token', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/profile',
        payload: { username: 'newname' },
      });

      expect(response.statusCode).toBe(401);
    });

    it('PUT /api/v1/account/email should return 401 without token', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/email',
        payload: {
          newEmail: `updated-${Date.now()}@example.com`,
          currentPassword: 'dummy',
        },
      });

      expect(response.statusCode).toBe(401);
    });
  });

  describe('GET /api/v1/account/profile', () => {

    it('should return user profile with valid token', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${userToken}` },
      });

      expect(response.statusCode).toBe(200);
      
      const body = response.json();
      expect(body).toHaveProperty('success');
      expect(body.success).toBe(true);
      expect(body).toHaveProperty('data');
      expect(body.data).toHaveProperty('id');
      expect(body.data).toHaveProperty('email');
    });

    it('should match OpenAPI schema', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${userToken}` },
      });

      const validation = validateResponse('/api/v1/account/profile', 'GET', 200, response.json());
      expect(validation.valid).toBe(true);
    });

    it('should not expose password', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${userToken}` },
      });

      const body = response.json();
      expect(body.data).not.toHaveProperty('password');
    });

    it('should include language preferences if available', async () => {
      const response = await app.inject({
        method: 'GET',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${userToken}` },
      });

      const body = response.json();
      // languagePreferences may or may not be present
      if (body.data.languagePreferences) {
        expect(body.data.languagePreferences).toBeTypeOf('object');
      }
    });
  });

  describe('PUT /api/v1/account/profile', () => {
    it('updates only the signed-in customer and keeps another customer profile unchanged', async () => {
      const { token: otherToken, user: otherUser } = await createUserWithToken();
      const readProfile = (token: string) => app.inject({
        method: 'GET',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${token}` },
      });

      const original = await readProfile(otherToken);
      expect(original.statusCode).toBe(200);
      expect(original.json().data.id).toBe(otherUser.id);
      const updated = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${userToken}` },
        payload: { username: 'account-ownership-check' },
      });
      expect(updated.statusCode).toBe(200);
      expect((await readProfile(userToken)).json().data).toMatchObject({
        id: userId,
        username: 'account-ownership-check',
      });
      expect((await readProfile(otherToken)).json().data).toEqual(original.json().data);
      expect(await getTestPrisma().user.findUnique({
        where: { id: otherUser.id },
        select: { username: true },
      })).toEqual({ username: otherUser.username });
    });

    it('should update username', async () => {
      const newUsername = `updated-${Date.now()}`;
      
      const response = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          username: newUsername,
        },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should update avatar', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          avatar: 'https://example.com/new-avatar.jpg',
        },
      });

      expect(response.statusCode).toBe(200);
    });

    it('should return 400 for short username', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          username: 'ab', // Min 3 characters
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should return 400 for too long username', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          username: 'a'.repeat(51), // Max 50 characters
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it('should accept empty payload (no changes)', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/profile',
        headers: { authorization: `Bearer ${userToken}` },
        payload: {},
      });

      expect(response.statusCode).toBe(200);
    });
  });

  describe('PUT /api/v1/account/email', () => {
    it('should return 400 when currentPassword is missing', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/email',
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          newEmail: `missing-password-${Date.now()}@example.com`,
        },
      });

      expect(response.statusCode).toBe(400);
      const body = response.json();
      expect(body.success).toBe(false);
      expect(body.error?.code).toBe('VALIDATION_ERROR');
    });

    it('should return 400 when currentPassword is incorrect', async () => {
      const response = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/email',
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          newEmail: `wrong-password-${Date.now()}@example.com`,
          currentPassword: 'wrong-password',
        },
      });

      expect(response.statusCode).toBe(400);
      const body = response.json();
      expect(body.success).toBe(false);
      expect(body.error?.code).toBe('INVALID_PASSWORD');
    });

    it('should update email when currentPassword is valid', async () => {
      const newEmail = `updated-${Date.now()}@example.com`;

      const response = await app.inject({
        method: 'PUT',
        url: '/api/v1/account/email',
        headers: { authorization: `Bearer ${userToken}` },
        payload: {
          newEmail,
          currentPassword: userPassword,
        },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json();
      expect(body.success).toBe(true);
      expect(body.data.email).toBe(newEmail);
      expect(body.data.id).toBe(userId);
    });
  });

  it('prevents reactivation of a closed account and keeps its old access and refresh tokens revoked', async () => {
    const { user } = await createUserWithToken();
    const admin = await createAdminWithToken();
    const login = await app.inject({
      method: 'POST', url: '/api/v1/auth/login',
      payload: { email: user.email, password: user.password },
    });
    expect(login.statusCode).toBe(200);
    const { access_token, refresh_token } = login.json().data;
    expect(access_token).toEqual(expect.any(String));
    expect(refresh_token).toEqual(expect.any(String));
    const headers = { authorization: `Bearer ${access_token}` };
    const before = await getTestPrisma().user.findUniqueOrThrow({ where: { id: user.id } });
    const removed = await app.inject({
      method: 'DELETE', url: '/api/v1/account', headers,
      payload: { currentPassword: user.password },
    });
    expect(removed.statusCode).toBe(200);
    expect(await getTestPrisma().user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({
      isActive: false, closedAt: expect.any(Date), sessionVersion: before.sessionVersion + 1,
    });
    const reactivated = await app.inject({
      method: 'PUT', url: `/api/v1/admin/users/${user.id}`,
      headers: { authorization: `Bearer ${admin.token}` }, payload: { isActive: true },
    });
    expect(reactivated.statusCode).toBe(409);
    expect(reactivated.json().error.code).toBe('CONFLICT');
    expect(await getTestPrisma().user.findUniqueOrThrow({ where: { id: user.id } })).toMatchObject({
      isActive: false, closedAt: expect.any(Date), sessionVersion: before.sessionVersion + 1,
    });
    expect((await app.inject({ method: 'GET', url: '/api/v1/account/profile', headers })).statusCode).toBe(401);
    expect((await app.inject({
      method: 'POST', url: '/api/v1/auth/refresh', payload: { refresh_token },
    })).statusCode).toBe(401);
  });

  it('I requires the current password to delete an account and leaves rejected accounts active', async () => {
    const headers = { authorization: `Bearer ${userToken}` };
    const missing = await app.inject({ method: 'DELETE', url: '/api/v1/account', headers, payload: {} });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().error.code).toBe('VALIDATION_ERROR');
    expect((await getTestPrisma().user.findUniqueOrThrow({ where: { id: userId } })).isActive).toBe(true);
    const wrong = await app.inject({ method: 'DELETE', url: '/api/v1/account', headers, payload: { currentPassword: 'wrong-password' } });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error.code).toBe('INVALID_PASSWORD');
    expect((await getTestPrisma().user.findUniqueOrThrow({ where: { id: userId } })).isActive).toBe(true);
    const correct = await app.inject({ method: 'DELETE', url: '/api/v1/account', headers, payload: { currentPassword: userPassword } });
    expect(correct.statusCode).toBe(200);
    expect(correct.json().data.deleted).toBe(true);
    expect((await getTestPrisma().user.findUniqueOrThrow({ where: { id: userId } })).isActive).toBe(false);
  });
});
