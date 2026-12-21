import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { prisma } from '@/config/database';
import { callContract } from '@/core/extensions/runtime/plugin-runtime';
import { createTestApp } from '../helpers/create-test-app';
import { createAdminWithToken } from '../helpers/auth';
import { installFixturePlugin, removeFixturePlugin } from '../helpers/fixture-plugin';

describe('Installed attribution contract runtime', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let adminUserId: string;
  const slug = 'attribution-runtime-' + randomUUID().slice(0, 8);
  beforeAll(async () => {
    app = await createTestApp();
    const admin = await createAdminWithToken(); adminToken = admin.token; adminUserId = admin.user.id;
    await installFixturePlugin({ app, adminToken, adminUserId }, slug, 'integration', [{ name: 'attribution', version: 1 }],
      `module.exports = { register(ctx) { ctx.contracts.implement('attribution', 1, {
        describe: () => ({ ready: true }),
        resolve: input => input.code === 'invalid-output' ? ({ outcome: 'attributed', reference: 'missing-expiration' }) : input.code === 'campaign' ? ({ outcome: 'attributed', reference: 'server-owned-reference', expiresAt: new Date(Date.now() + 60000).toISOString() }) : ({ outcome: 'ignored' })
      }); } };`);
  });
  afterAll(async () => {
    if (app) { await removeFixturePlugin({ app, adminToken, adminUserId }, slug); await app.close(); }
    if (adminUserId) await prisma.user.deleteMany({ where: { id: adminUserId } });
  });
  it('enables the installed provider and invokes schema-validated describe and resolve through Core', async () => {
    expect(await callContract(slug, 'attribution', 1, 'describe', {})).toEqual({ ready: true });
    expect(await callContract(slug, 'attribution', 1, 'resolve', { code: 'campaign', customerId: null, previousReference: null }))
      .toMatchObject({ outcome: 'attributed', reference: 'server-owned-reference' });
    expect(await callContract(slug, 'attribution', 1, 'resolve', { code: 'unknown', customerId: null, previousReference: null }))
      .toEqual({ outcome: 'ignored' });
    await expect(callContract(slug, 'attribution', 1, 'resolve', { code: 'invalid-output', customerId: null, previousReference: null })).rejects.toThrow();
  });
});
