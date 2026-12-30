import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Writable } from 'node:stream';
import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { prisma } from '@/config/database';
import { env } from '@/config/env';
import { assertCurrentDatabase, validateDatabaseUrl } from '@/config/test-lane';
import { optionalAuthMiddleware } from '@/core/auth/middleware';
import * as runtime from '@/core/extensions/runtime/plugin-runtime';
import { accessDigitalDelivery } from '@/core/guest/digital-delivery';
import { digitalDeliveryRoutes } from '@/core/guest/digital-delivery-routes';
import { claimGuestOrder } from '@/core/guest/service';
import { sharedProtection } from '@/infra/shared-protection';
import { PasswordUtils } from '@/utils/password';
import { signJwt } from '../helpers/auth';
import { createTestProduct } from '../helpers/fixtures';
import { disconnectDatabase } from '../helpers/db';

const digest = (value: string) => createHash('sha256').update(value).digest();
const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { resolve, promise };
};

/** Real PostgreSQL ordering with a controlled provider; installed plugin certification is separate. */
it('serializes claim and independent revocation with the final PostgreSQL release decision', async () => {
  validateDatabaseUrl(process.env.DATABASE_URL_TEST!);
  const [identity] = await prisma.$queryRaw<Array<{ name: string; system: string }>>`
    SELECT current_database() AS name, system_identifier::text AS system FROM pg_control_system()`;
  assertCurrentDatabase(identity?.name);
  if (process.env.VERIFY_POSTGRES_SYSTEM_ID && identity?.system !== process.env.VERIFY_POSTGRES_SYSTEM_ID) throw new Error('Unexpected PostgreSQL cluster');
  const [{ role }] = await prisma.$queryRaw<[{ role: string }]>`SELECT current_setting('session_replication_role') AS role`;
  expect(role).toBe('origin');
  const orderId = randomUUID(), slug = `delivery-fixture-${randomUUID()}`;
  const credential = randomBytes(32).toString('base64url'), claim = randomBytes(32).toString('base64url');
  const revocable = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + 5 * 60_000);
  const password = await PasswordUtils.hash(randomBytes(24).toString('base64url'));
  const foreignUnit = await prisma.fulfillmentUnit.findFirst({ select: { id: true, orderId: true } });
  const existing = await prisma.productVariant.findFirst({ include: { product: true } });
  const created = existing ? null : await createTestProduct();
  const product = existing?.product ?? created!;
  const variant = existing ?? created?.variants[0];
  if (!variant) throw new Error('Delivery fixture requires a catalog variant');
  const fixture = await prisma.$transaction(async tx => {
    const buyer = await tx.user.create({ data: { email: `delivery-${orderId}@example.test`,
      username: `delivery-${orderId}`, password, emailVerified: true, role: 'USER' } });
    const principal = await tx.checkoutGuestPrincipal.create({ data: { sessionDigest: randomBytes(32), expiresAt } });
    const quote = await tx.checkoutQuote.create({ data: { guestPrincipalId: principal.id, source: 'ITEMS',
      confirmationDigest: randomBytes(32), expiresAt } });
    await tx.pluginInstall.create({ data: { slug, name: slug, version: '1.0.0',
      zipHash: 'a'.repeat(64), manifestJson: { contracts: [{ name: 'digitalDelivery', version: 1 }] } } });
    const installation = await tx.pluginInstallation.create({ data: { pluginSlug: slug, instanceKey: 'default' } });
    await tx.order.create({ data: { id: orderId, orderNumber: `TEST-${orderId}`, customerEmail: buyer.email,
      guestPrincipalId: principal.id, advancedOrderVersion: 1, status: 'DELIVERED', paymentStatus: 'NOT_REQUIRED',
      checkoutQuoteId: quote.id, purchasePrincipalKey: `guest:${principal.id}`, idempotencyKey: randomUUID(),
      idempotencyFingerprint: randomBytes(32).toString('hex'), classification: 'TEST',
      subtotalAmount: 0, totalAmount: 0, checkoutTerms: { version: 2, shippingNetMinor: '0', shippingTaxMinor: '0' } } });
    await tx.guestOrderCredential.createMany({ data: [
      { orderId, digest: digest(credential), purpose: 'ACCESS', expiresAt },
      { orderId, digest: digest(claim), purpose: 'CLAIM', expiresAt },
      { orderId, digest: digest(revocable), purpose: 'ACCESS', expiresAt },
    ] });
    const item = await tx.orderItem.create({ data: { orderId, productId: product.id, variantId: variant.id, quantity: 1,
      unitPrice: 0, lineTotal: 0, catalogSnapshot: { source: 'order-time', productId: product.id, variantId: variant.id,
        productName: product.name, variantName: variant.name, skuCode: variant.skuCode, productType: 'digital',
        variantAttributes: {}, productTypeData: {}, productImages: [], productTranslations: {} } } });
    const unit = await tx.fulfillmentUnit.create({ data: { orderId, orderItemId: item.id, ordinal: 1, kind: 'DIGITAL',
      status: 'DELIVERED', grossMinor: 0n, discountMinor: 0n, merchandiseNetMinor: 0n, itemTaxMinor: 0n } });
    const execution = await tx.fulfillmentExecution.create({ data: { fulfillmentUnitId: unit.id, sequence: 1, requestKey: randomUUID(),
      inputDigest: randomBytes(32), installationId: installation.id, installationGeneration: installation.protectionGeneration,
      providerScope: `extension:${installation.id}`, status: 'SUCCEEDED', finalizedAt: new Date() } });
    await tx.fulfillmentObservation.create({ data: { executionId: execution.id, sourceScope: execution.providerScope,
      sourceEventKey: randomUUID(), evidenceDigest: randomBytes(32), evidence: { fixture: 'digital-delivery' },
      disposition: 'APPLIED', outcome: 'SUCCEEDED' } });
    return { buyer, principal, quote, unit, installation, execution };
  });
  const { buyer } = fixture;
  const ref = { orderId, unitId: fixture.unit.id };
  const guest = { kind: 'GUEST' as const, access: { credential: digest(credential) } };
  const material = { payload: { secret: 'joint-verification-fixture' } };
  const provider = vi.spyOn(runtime, 'callDigitalDelivery').mockResolvedValue(material);
  const httpLogs: string[] = [];
  const app = Fastify({ logger: { stream: new Writable({ write(chunk, _encoding, done) { httpLogs.push(String(chunk)); done(); } }) } });
  app.addHook('onRequest', optionalAuthMiddleware);
  await app.register(digitalDeliveryRoutes);
  const origin = new URL(env.STOREFRONT_URL).origin;
  const url = `/orders/${orderId}/fulfillment-units/${fixture.unit.id}/digital-delivery/release`;
  const http = (headers: Record<string, string>, requestUrl = url) => app.inject({
    method: 'POST', url: requestUrl, headers: { origin, ...headers }, payload: { payload: {} },
  });
  const started = deferred(), resume = deferred();
  const revokeStarted = deferred(), commitRevocation = deferred();
  let extraExecution: string | undefined;
  let running: Promise<unknown> | undefined, revocation: Promise<void> | undefined;
  try {
    // Release wins in this ordering. Claim can affect subsequent requests only.
    await expect(accessDigitalDelivery(ref, guest, 'release', {})).resolves.toEqual(material.payload);
    await expect(accessDigitalDelivery({ ...ref, unitId: randomUUID() }, guest, 'release', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(accessDigitalDelivery({ ...ref, orderId: randomUUID() }, guest, 'release', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    if (foreignUnit) {
      await expect(accessDigitalDelivery({ ...ref, unitId: foreignUnit.id }, guest, 'release', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(accessDigitalDelivery({ orderId: foreignUnit.orderId, unitId: foreignUnit.id }, guest, 'release', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect((await http({ 'x-checkout-guest-access': credential })).json().data).toEqual(material.payload);
    await prisma.pluginInstallation.update({ where: { id: fixture.installation.id }, data: { enabled: false } });
    await expect(accessDigitalDelivery(ref, guest, 'release', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await prisma.pluginInstallation.update({ where: { id: fixture.installation.id }, data: { enabled: true } });
    await prisma.pluginInstall.update({ where: { slug }, data: { manifestJson: { contracts: [{ name: 'digitalDelivery', version: 2 }] } } });
    await expect(accessDigitalDelivery(ref, guest, 'release', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await prisma.pluginInstall.update({ where: { slug }, data: { manifestJson: { contracts: [{ name: 'digitalDelivery', version: 1 }] } } });

    provider.mockImplementationOnce(async () => {
      await prisma.pluginInstallation.update({ where: { id: fixture.installation.id }, data: { protectionGeneration: { increment: 1 } } });
      return material;
    });
    await expect(accessDigitalDelivery(ref, guest, 'release', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    provider.mockImplementationOnce(async () => {
      await prisma.fulfillmentUnit.update({ where: { id: fixture.unit.id }, data: { revision: { increment: 1 } } });
      return material;
    });
    await expect(accessDigitalDelivery(ref, guest, 'release', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // A second session holds an uncommitted proof update. The final read must
    // wait for that row even though the updater does not lock the order.
    expect((await http({ 'x-checkout-guest-access': revocable })).json().data).toEqual(material.payload);
    let writerPid: number | undefined;
    provider.mockImplementationOnce(async () => {
      revocation = prisma.$transaction(async tx => {
        [{ pid: writerPid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
        await tx.guestOrderCredential.update({ where: { digest: digest(revocable) }, data: { revokedAt: new Date() } });
        revokeStarted.resolve();
        await commitRevocation.promise;
      }, { timeout: 10_000 });
      await Promise.race([revokeStarted.promise, revocation]);
      return material;
    });
    const denied = http({ 'x-checkout-guest-access': revocable });
    running = denied;
    let blockedByWriter = false;
    try {
      await Promise.race([revokeStarted.promise, denied.then(() => { throw new Error('Release finished before the proof write'); })]);
      const deadline = Date.now() + 3_000;
      while (!blockedByWriter && Date.now() < deadline) {
        [{ blocked: blockedByWriter }] = await prisma.$queryRaw<[{ blocked: boolean }]>`
          SELECT EXISTS (SELECT 1 FROM pg_stat_activity
            WHERE datname = current_database() AND ${writerPid}::int = ANY(pg_blocking_pids(pid))) AS blocked`;
        if (!blockedByWriter) await delay(20);
      }
    } finally { commitRevocation.resolve(); }
    await revocation;
    expect(blockedByWriter).toBe(true);
    const deniedResponse = await denied;
    expect(deniedResponse.statusCode).toBe(404);
    expect(deniedResponse.headers['cache-control']).toBe('private, no-store');
    expect(deniedResponse.headers.etag).toBeUndefined();
    expect(deniedResponse.body).not.toContain(material.payload.secret);

    provider.mockImplementationOnce(async () => { started.resolve(); await resume.promise; return material; });
    running = accessDigitalDelivery(ref, guest, 'release', {}).catch(error => error);
    await Promise.race([started.promise, running.then(() => { throw new Error('Provider was not invoked'); })]);
    // Claim commits while plugin work is suspended, proving the Core order lock was released.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 5_000);
    try {
      await expect(claimGuestOrder(orderId, buyer.id, claim)).resolves.toEqual({ orderId, claimed: true });
      const [clock] = await prisma.$queryRaw<[{ current: boolean }]>`
        SELECT "claimedAt" <= clock_timestamp() AS current FROM public.orders WHERE id = ${orderId}`;
      expect(clock.current).toBe(true);
    } finally { vi.useRealTimers(); }
    resume.resolve();
    await expect(running).resolves.toMatchObject({ code: 'NOT_FOUND' });
    await expect(accessDigitalDelivery(ref, guest, 'release', {})).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await prisma.guestOrderCredential.count({ where: { orderId, revokedAt: null } })).toBe(0);
    const session = await prisma.user.findUniqueOrThrow({ where: { id: buyer.id }, select: { sessionVersion: true } });
    await expect(accessDigitalDelivery(ref, { kind: 'ACCOUNT', userId: buyer.id, ...session, expiresAt: expiresAt.getTime() },
      'release', {})).resolves.toEqual(material.payload);
    expect(provider.mock.calls.at(-1)?.[2].authorization).toMatchObject({ subject: { kind: 'ACCOUNT', customerId: buyer.id }, claimedAt: expect.any(String) });
    expect(await prisma.eventRecord.count({ where: { aggregateId: orderId } })).toBe(0);
    expect((await http({ authorization: `Bearer ${signJwt(buyer)}` })).json().data).toEqual(material.payload);
    provider.mockRejectedValueOnce(new Error(material.payload.secret));
    const providerFailure = await http({ authorization: `Bearer ${signJwt(buyer)}` });
    expect(providerFailure.statusCode).toBe(503);
    expect(providerFailure.body).not.toContain(material.payload.secret);
    provider.mockImplementationOnce(async () => {
      const newer = await prisma.fulfillmentExecution.create({ data: { fulfillmentUnitId: fixture.unit.id, sequence: 2,
        requestKey: randomUUID(), inputDigest: randomBytes(32), installationId: fixture.installation.id,
        installationGeneration: 1n, providerScope: fixture.execution.providerScope } });
      extraExecution = newer.id;
      return material;
    });
    const movedExecution = await http({ authorization: `Bearer ${signJwt(buyer)}` });
    expect(movedExecution.statusCode).toBe(404);
    expect(movedExecution.body).not.toContain(material.payload.secret);
    expect(httpLogs.join('')).not.toContain(material.payload.secret);
  } finally {
    resume.resolve();
    commitRevocation.resolve();
    await Promise.allSettled([running, revocation]);
    provider.mockRestore();
    await app.close();
    sharedProtection.close();
    await prisma.$transaction(async tx => {
      const fixtureOrder = await tx.order.findUnique({ where: { id: orderId }, select: { orderNumber: true, guestPrincipalId: true } });
      if (fixtureOrder?.orderNumber !== `TEST-${orderId}` || fixtureOrder.guestPrincipalId !== fixture.principal.id) {
        throw new Error('Refusing cleanup outside the owned QA fixture');
      }
      // Test-only teardown of append-only facts by exact IDs. No other session
      // sees replication mode; all authorization and lock checks ran in origin mode.
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
      expect(await tx.fulfillmentObservation.deleteMany({ where: { executionId: fixture.execution.id } })).toEqual({ count: 1 });
      const ownedExecutions = extraExecution ? [fixture.execution.id, extraExecution] : [fixture.execution.id];
      expect(await tx.fulfillmentExecution.deleteMany({ where: { id: { in: ownedExecutions }, fulfillmentUnitId: fixture.unit.id,
        installationId: fixture.installation.id } })).toEqual({ count: ownedExecutions.length });
      expect(await tx.fulfillmentUnit.deleteMany({ where: { id: fixture.unit.id, orderId } })).toEqual({ count: 1 });
      await tx.$executeRaw`SET LOCAL session_replication_role = origin`;
      await tx.guestOrderCredential.deleteMany({ where: { orderId } });
      await tx.orderItem.deleteMany({ where: { orderId } });
      await tx.order.delete({ where: { id: orderId } });
      await tx.checkoutQuote.delete({ where: { id: fixture.quote.id } });
      await tx.checkoutGuestPrincipal.delete({ where: { id: fixture.principal.id } });
      await tx.pluginInstall.delete({ where: { slug } });
      await tx.user.delete({ where: { id: buyer.id } });
      if (!existing) await tx.product.delete({ where: { id: product.id } });
    });
    await disconnectDatabase();
    await prisma.$disconnect();
  }
});
