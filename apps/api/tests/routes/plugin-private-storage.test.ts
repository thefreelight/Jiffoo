import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import jwt from 'jsonwebtoken';
import { buildApp } from '@/server';
import { prisma } from '@/config/database';
import { env } from '@/config/env';
import { PluginStorageService, createStorageApi, type StorageAuthorization } from '@/core/plugin-storage/service';
import { fileUrlSecret, signPublicFileGrant } from '@/core/plugin-storage/grants';
import { recordTaskPrincipal, withTaskScope } from '@/core/plugins/tasks';
import { PluginTaskWorker } from '@/core/plugins/task-worker';
import { LocalUploadedObjectStore, type UploadedObjectStore } from '@/core/storage/uploaded-object-store';
import { createUserWithToken } from '../helpers/auth';
import { pageFiles, pageManifest, pageZip } from '../fixtures/plugin-pages';
import { pluginVideo } from '../fixtures/plugin-video';
import { image, s3Store } from '../helpers/uploaded-storage-fixture';
import { tcpRelay } from '../helpers/error-http-fixture';
import { startThemeChild, stopThemeChild, themeHttp } from '../helpers/theme-package-fixture';
import { sanitizeData } from 'shared/logger';

const slug = 'p4-storage-fixture';
let app: Awaited<ReturnType<typeof buildApp>>;
let customer: Awaited<ReturnType<typeof createUserWithToken>>;
let other: Awaited<ReturnType<typeof createUserWithToken>>;
let admin: Awaited<ReturnType<typeof createUserWithToken>>;
let installationId: string, zipHash: string, directory: string;
let generation: bigint;
let session: { pluginToken: string; sessionId: string };
const headers = () => ({ authorization: `Bearer ${session.pluginToken}`, origin: 'null' });
const authority = (id?: string): StorageAuthorization => async () => ({ installationId, generation, principal: { type: 'customer', id: id ?? customer.user.id } });
const issue = async (actor = customer, surface = 'shop') => {
  const result = await app.inject({ method: 'POST', url: `/api/v1/plugin-pages/${slug}/session`, headers: { authorization: `Bearer ${actor.token}`, origin: surface === 'shop' ? 'http://localhost:3003' : 'http://localhost:3002' }, payload: { surface, pageId: surface === 'shop' ? 'studio' : 'reports' } });
  expect(result.statusCode, result.body).toBe(200); return result.json().data;
};
const upload = async (bytes: Buffer, type = 'image/png', token = session.pluginToken) => {
  const boundary = randomUUID();
  return app.inject({ method: 'POST', url: `/api/v1/plugin-storage/${slug}/files`, headers: { authorization: `Bearer ${token}`, origin: 'null', 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="unsafe.html"\r\nContent-Type: ${type}\r\n\r\n`), bytes, Buffer.from(`\r\n--${boundary}--\r\n`)]) });
};

beforeAll(async () => {
  vi.stubEnv('STOREFRONT_URL', 'http://localhost:3003'); vi.stubEnv('ADMIN_URL', 'http://localhost:3002');
  app = await buildApp(); directory = await fs.mkdtemp(path.join(os.tmpdir(), 'jiffoo-p4-test-'));
  customer = await createUserWithToken(); other = await createUserWithToken(); admin = await createUserWithToken({ role: 'ADMIN' });
  const manifest = pageManifest(slug); delete manifest.serviceDependencies; delete manifest.services; delete manifest.tasks;
  const bytes = await pageZip(pageFiles(manifest)); zipHash = createHash('sha256').update(bytes).digest('hex');
  await prisma.pluginInstall.create({ data: { slug, name: manifest.name, version: manifest.version, manifestJson: JSON.parse(JSON.stringify(manifest)), zipHash, source: 'local-zip', entryModule: manifest.entryModule,
    packageBlobs: { create: { zipHash, bytes, sizeBytes: bytes.length } } } });
  const installation = await prisma.pluginInstallation.create({ data: { pluginSlug: slug, instanceKey: 'default', enabled: true } });
  installationId = installation.id; generation = installation.protectionGeneration;
  session = await issue(); await recordTaskPrincipal(installationId, other.user);
});
afterEach(async () => {
  if (installationId) await prisma.pluginFileReference.updateMany({ where: { installationId, status: 'ACTIVE' }, data: { status: 'RELEASED', releasedAt: new Date() } });
});

afterAll(async () => {
  if (installationId) {
    await prisma.pluginFileReference.updateMany({ where: { installationId, status: 'ACTIVE' }, data: { status: 'RELEASED', releasedAt: new Date() } });
    await prisma.$transaction(tx => PluginStorageService.purgeInstallation(tx, installationId, 'test'));
    await new PluginStorageService().cleanup();
    await prisma.pluginFile.deleteMany({ where: { installationId } });
    await prisma.pluginFileCleanup.deleteMany({ where: { installationId } });
    await prisma.pluginFilePublication.deleteMany({ where: { installationId } });
    await prisma.pluginFileReference.deleteMany({ where: { installationId } });
    await prisma.pluginFileOperation.deleteMany({ where: { installationId } });
    await prisma.pluginActionGrant.deleteMany({ where: { installationId } });
    await prisma.pluginInstall.deleteMany({ where: { slug } });
  }
  await app?.close(); if (directory) await fs.rm(directory, { recursive: true, force: true }); vi.unstubAllEnvs();
});

it('publishes an administrator image without transferring ownership and revokes public grants immediately', async () => {
  const service = new PluginStorageService();
  const adminSession = await issue(admin, 'admin');
  await prisma.pluginInstallation.update({ where: { id: installationId }, data: { grantedPermissions: ['actions:storage.publish', 'actions:storage.delete'] } });
  for (const action of ['storage.publish', 'storage.delete']) await prisma.pluginActionGrant.upsert({
    where: { installationId_principalId_action: { installationId, principalId: admin.user.id, action } },
    create: { installationId, principalId: admin.user.id, action, grantedBy: admin.user.id }, update: {},
  });
  const uploaded = await upload(await image(), 'image/png', adminSession.pluginToken);
  expect(uploaded.statusCode, uploaded.body).toBe(200);
  const reference = uploaded.json().data.reference;
  const authorize: StorageAuthorization = async () => ({ installationId, generation, principal: { type: 'admin', id: admin.user.id } });
  const video = await service.put(authorize, pluginVideo(), 'video/mp4');
  await expect(service.publish(authorize, video.reference)).rejects.toHaveProperty('code', 'FORBIDDEN_FILE_TYPE');
  const published = await service.publish(authorize, reference);
  expect(await service.publish(authorize, reference)).toEqual(published);
  const file = await prisma.pluginFile.findUniqueOrThrow({ where: { id: reference } });
  expect(file.ownerId).toBe(admin.user.id);
  await expect(service.get(authority(), reference)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
  const grant = signPublicFileGrant({ publicationId: published.publicationId, fileId: reference, installationId,
    generation: generation.toString(), revision: file.publicationRevision.toString(), sha256: file.sha256! }, new Date());
  const publicPath = `/api/v1/plugin-public-files/${published.publicationId}?token=${encodeURIComponent(grant.token)}`;
  expect((await app.inject(publicPath)).statusCode).toBe(200);
  await prisma.user.update({ where: { id: admin.user.id }, data: { isActive: false } });
  try { expect((await app.inject(publicPath)).statusCode).toBe(200); }
  finally { await prisma.user.update({ where: { id: admin.user.id }, data: { isActive: true } }); }
  const expired = signPublicFileGrant({ publicationId: published.publicationId, fileId: reference, installationId,
    generation: generation.toString(), revision: file.publicationRevision.toString(), sha256: file.sha256! }, new Date(Date.now() - 120_000));
  expect((await app.inject(`/api/v1/plugin-public-files/${published.publicationId}?token=${encodeURIComponent(expired.token)}`)).statusCode).toBe(404);
  expect((await app.inject(`/api/v1/plugin-public-files/${randomUUID()}?token=${encodeURIComponent(grant.token)}`)).statusCode).toBe(404);
  await service.unpublish(authorize, reference);
  expect((await app.inject(publicPath)).statusCode).toBe(404);
  expect(await service.publish(authorize, reference)).not.toEqual(published);
  expect((await app.inject(publicPath)).statusCode).toBe(404);
  const moderator = await createUserWithToken({ role: 'ADMIN' });
  await issue(moderator, 'admin');
  await prisma.pluginActionGrant.create({ data: { installationId, principalId: moderator.user.id, action: 'storage.publish', grantedBy: admin.user.id } });
  const moderate: StorageAuthorization = async () => ({ installationId, generation, principal: { type: 'admin', id: moderator.user.id } });
  await expect(service.publish(moderate, reference)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
  await expect(service.unpublish(moderate, reference)).resolves.toEqual({ revoked: true });
});

it('serializes retain against deletion and recovers an interrupted deletion through the existing cleanup lease', async () => {
  const store = new LocalUploadedObjectStore(directory);
  let failDelete = true;
  const failing: UploadedObjectStore = {
    initialize: () => store.initialize(), list: prefix => store.list(prefix),
    put: (...args) => store.put(...args), get: (...args) => store.get(...args),
    read: (...args) => store.read(...args), head: (...args) => store.head(...args),
    delete: async (...args) => { if (failDelete) throw new Error('Storage unavailable'); await store.delete(...args); },
  };
  const service = new PluginStorageService(failing);
  await issue(admin, 'admin');
  await prisma.pluginInstallation.update({ where: { id: installationId }, data: { grantedPermissions: ['actions:storage.delete'] } });
  await prisma.pluginActionGrant.upsert({ where: { installationId_principalId_action: { installationId, principalId: admin.user.id, action: 'storage.delete' } },
    create: { installationId, principalId: admin.user.id, action: 'storage.delete', grantedBy: admin.user.id }, update: {} });
  const authorize: StorageAuthorization = async () => ({ installationId, generation, principal: { type: 'admin', id: admin.user.id } });
  const file = await service.put(authority(), Buffer.from('retained content'), 'text/plain');
  const race = await Promise.allSettled([service.reference(authority(), file.reference, 'race:one', true), service.deleteFile(authorize, file.reference, 'race-delete')]);
  expect(race.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  if (race[0].status === 'fulfilled') {
    expect(race[1]).toMatchObject({ status: 'rejected', reason: { code: 'PLUGIN_FILE_REFERENCED' } });
    await service.reference(authority(), file.reference, 'race:one', false);
  }
  const operation = await service.deleteFile(authorize, file.reference, 'race-delete');
  await service.cleanup();
  expect(await service.deletion(authorize, operation.operationId)).toMatchObject({ status: 'PENDING', lastError: 'UPLOAD_STORAGE_UNAVAILABLE' });
  const cleanup = await prisma.pluginFileCleanup.findFirstOrThrow({ where: { operationId: operation.operationId } });
  await prisma.pluginFileCleanup.update({ where: { id: cleanup.id }, data: { leaseUntil: new Date(Date.now() + 60_000), nextAttemptAt: new Date(0), claimToken: randomUUID() } });
  failDelete = false;
  await service.cleanup();
  expect((await service.deletion(authorize, operation.operationId)).status).toBe('PENDING');
  await prisma.pluginFileCleanup.update({ where: { id: cleanup.id }, data: { leaseUntil: new Date(0) } });
  await service.cleanup();
  expect(await service.deletion(authorize, operation.operationId)).toMatchObject({ status: 'DELETED', lastError: null });
  expect(await store.head(cleanup.objectKey)).toBeNull();
});

it('blocks installation purge transactionally while registered references remain', async () => {
  const service = new PluginStorageService();
  const file = await service.put(authority(), Buffer.from('retain through purge'), 'text/plain');
  await service.reference(authority(), file.reference, 'purge:one', true);
  const operationsBefore = await prisma.pluginFileOperation.count({ where: { installationId } });
  await expect(prisma.$transaction(tx => PluginStorageService.purgeInstallation(tx, installationId, admin.user.id)))
    .rejects.toHaveProperty('code', 'PLUGIN_FILE_REFERENCED');
  expect(await service.get(authority(), file.reference)).toEqual(Buffer.from('retain through purge'));
  expect(await prisma.pluginFileCleanup.count({ where: { fileId: file.reference } })).toBe(0);
  expect(await prisma.pluginFileOperation.count({ where: { installationId } })).toBe(operationsBefore);
  await service.reference(authority(), file.reference, 'purge:one', false);
});

it('blocks referenced files, lets an authorized administrator delete customer files, and preserves deletion outcomes', async () => {
  const service = new PluginStorageService();
  await issue(admin, 'admin');
  await prisma.pluginInstallation.update({ where: { id: installationId }, data: { grantedPermissions: ['actions:storage.delete'] } });
  await prisma.pluginActionGrant.upsert({ where: { installationId_principalId_action: { installationId, principalId: admin.user.id, action: 'storage.delete' } },
    create: { installationId, principalId: admin.user.id, action: 'storage.delete', grantedBy: admin.user.id }, update: {} });
  const authorize: StorageAuthorization = async () => ({ installationId, generation, principal: { type: 'admin', id: admin.user.id } });
  const file = await service.put(authority(), await image(), 'image/png');
  await service.reference(authority(), file.reference, 'presentation:one', true);
  await expect(service.deleteFile(authorize, file.reference, 'delete-test')).rejects.toHaveProperty('code', 'PLUGIN_FILE_REFERENCED');
  await service.reference(authority(), file.reference, 'presentation:one', false);
  const operation = await service.deleteFile(authorize, file.reference, 'delete-test');
  const concurrent = await Promise.all([service.deleteFile(authorize, file.reference, 'delete-test'), service.deleteFile(authorize, file.reference, 'delete-test')]);
  expect(concurrent).toEqual([operation, operation]);
  expect(await service.deleteFile(authorize, file.reference, 'delete-test')).toEqual(operation);
  await expect(service.get(authority(), file.reference)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
  await service.cleanup();
  expect(await service.deletion(authorize, operation.operationId)).toMatchObject({ status: 'DELETED', erasureScope: 'active-object' });
  expect(await service.deleteFile(authorize, file.reference, 'delete-test')).toMatchObject({ operationId: operation.operationId, status: 'DELETED' });
  await expect(service.deleteFile(authorize, randomUUID(), 'delete-test')).rejects.toHaveProperty('code', 'PLUGIN_FILE_IDEMPOTENCY_CONFLICT');
});

it('keeps MP4 uploads owner-scoped and serves signed reads only as attachments', async () => {
  const bytes = pluginVideo();
  const uploaded = await upload(bytes, 'video/mp4');
  expect(uploaded.statusCode, uploaded.body).toBe(200);
  const file = uploaded.json().data;
  expect(file).toMatchObject({ contentType: 'video/mp4', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  const service = new PluginStorageService();
  await expect(service.get(authority(other.user.id), file.reference)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
  const issued = await app.inject({ method: 'POST', url: `/api/v1/plugin-storage/${slug}/files/${file.reference}/read-url`, headers: headers() });
  expect(issued.statusCode, issued.body).toBe(200);
  const read = await app.inject(issued.json().data.url);
  expect(read.statusCode).toBe(200);
  expect(read.rawPayload).toEqual(bytes);
  expect(read.headers['content-type']).toBe('video/mp4');
  expect(read.headers['content-disposition']).toBe(`attachment; filename="${file.reference}.mp4"`);
  expect(read.headers['x-content-type-options']).toBe('nosniff');
  expect(read.headers['cache-control']).toBe('private, no-store');
});

it('uploads only verified bytes and grants a transferable, revocable cookie-free image read', async () => {
  const bytes = await image(); const uploaded = await upload(bytes);
  expect(uploaded.statusCode, uploaded.body).toBe(200);
  const file = uploaded.json().data;
  const metadata = await prisma.pluginFile.findUniqueOrThrow({ where: { id: file.reference } });
  expect((await app.inject(`/uploads/${metadata.objectKey}`)).statusCode).toBe(404);
  expect(Object.keys(file).sort()).toEqual(['contentType', 'reference', 'sha256', 'size']);
  expect(file.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
  const issued = await app.inject({ method: 'POST', url: `/api/v1/plugin-storage/${slug}/files/${file.reference}/read-url`, headers: headers() });
  expect(issued.statusCode, issued.body).toBe(200);
  const url = issued.json().data.url;
  const token = new URL(url, 'http://core').searchParams.get('token')!;
  const claims = jwt.verify(token, fileUrlSecret(), { algorithms: ['HS256'] }) as jwt.JwtPayload;
  expect(JSON.stringify(sanitizeData({ url, query: { token } }))).not.toContain(token);
  expect(JSON.stringify(sanitizeData({ url: url.replace('?token=', '?%74oken=') }))).not.toContain(token);
  expect(claims.exp! - claims.iat!).toBe(60); expect(claims.disposition).toBe('inline');
  const read = await app.inject({ url, headers: { origin: 'null', cookie: 'untrusted=ignored' } });
  expect(read.statusCode, read.body).toBe(200); expect(read.rawPayload).toEqual(bytes);
  expect(read.headers['access-control-allow-origin']).toBe('null'); expect(read.headers['access-control-allow-credentials']).toBeUndefined();
  expect(read.headers['cache-control']).toBe('private, no-store'); expect(read.headers['x-content-type-options']).toBe('nosniff');
  expect((await app.inject({ method: 'HEAD', url })).statusCode).toBe(200);
  expect((await app.inject({ url: `/api/v1/plugin-files/${file.reference}`, headers: { authorization: `Bearer ${customer.token}` } })).statusCode).toBe(400);
  expect((await app.inject({ url: url + '&disposition=attachment' })).statusCode).toBe(400);
  expect((await app.inject({ url: url.replace(token, token.slice(0, -3) + 'bad') })).statusCode).toBe(404);
  const expired = jwt.sign({ ...claims, iat: Math.floor(Date.now() / 1000) - 61, exp: Math.floor(Date.now() / 1000) - 1 }, fileUrlSecret(), { algorithm: 'HS256', header: { alg: 'HS256', typ: 'plugin-file-v1' } });
  expect((await app.inject({ url: url.replace(token, expired) })).statusCode).toBe(404);
  const otherSession = await issue(other);
  const denied = await app.inject({ method: 'POST', url: `/api/v1/plugin-storage/${slug}/files/${file.reference}/read-url`, headers: { authorization: `Bearer ${otherSession.pluginToken}`, origin: 'null' } });
  expect(denied.statusCode).toBe(404);
  const otherSlug = 'p4-other-fixture';
  const otherManifest = pageManifest(otherSlug); delete otherManifest.serviceDependencies; delete otherManifest.services; delete otherManifest.tasks;
  const otherPlugin = await prisma.pluginInstall.create({ data: { slug: otherSlug, name: otherSlug, version: otherManifest.version,
    zipHash, source: 'local-zip', entryModule: otherManifest.entryModule, manifestJson: JSON.parse(JSON.stringify(otherManifest)), installations: { create: { instanceKey: 'default', enabled: true } } }, include: { installations: true } });
  try {
    await recordTaskPrincipal(otherPlugin.installations[0].id, customer.user);
    await expect(new PluginStorageService().get(async () => ({ installationId: otherPlugin.installations[0].id, generation: otherPlugin.installations[0].protectionGeneration,
      principal: { type: 'customer', id: customer.user.id } }), file.reference)).rejects.toMatchObject({ code: 'PLUGIN_FILE_NOT_FOUND' });
  } finally { await prisma.pluginInstall.delete({ where: { slug: otherSlug } }); }
  const save = await app.inject({ method: 'POST', url: `/api/v1/plugin-pages/${slug}/sessions/${session.sessionId}/download`,
    headers: { authorization: `Bearer ${customer.token}`, origin: 'http://localhost:3003' }, payload: { reference: file.reference } });
  expect(save.statusCode, save.body).toBe(200); expect(save.json().data.url).toMatch(/^\/plugin-downloads\//);
  const saved = await app.inject(save.json().data.url.replace('/plugin-downloads/', '/api/v1/plugin-files/'));
  expect(saved.headers['content-disposition']).toBe(`attachment; filename="${file.reference}.png"`);
  await prisma.pluginInstallation.update({ where: { id: installationId }, data: { enabled: false } });
  expect((await app.inject(url)).statusCode).toBe(404);
  await prisma.pluginInstallation.update({ where: { id: installationId }, data: { enabled: true, protectionGeneration: { increment: 1 } } });
  generation += 1n;
  expect((await app.inject(url)).statusCode).toBe(404);
  session = await issue();
});

it('a second API process verifies the same grant and object without local session authority', async () => {
  const bytes = await image(); const uploaded = await upload(bytes);
  expect(uploaded.statusCode, uploaded.body).toBe(200);
  const result = await app.inject({ method: 'POST', url: `/api/v1/plugin-storage/${slug}/files/${uploaded.json().data.reference}/read-url`, headers: headers() });
  expect(result.statusCode, result.body).toBe(200);
  const child = await startThemeChild('http');
  try {
    const read = await themeHttp(child, result.json().data.url);
    expect(read.status).toBe(200); expect(read.bytes).toEqual(bytes);
  } finally { await stopThemeChild(child); }
}, 60_000);

it('rejects oversized multipart and extra owner fields without publishing a file', async () => {
  const before = await prisma.pluginFile.count({ where: { installationId, state: 'READY' } });
  const oversized = await upload(Buffer.alloc(env.PLUGIN_UPLOAD_MAX_BYTES + 1, 'a'), 'text/plain');
  expect(oversized.statusCode, oversized.body).toBe(413);
  expect(oversized.json().error.code).toBe('PAYLOAD_TOO_LARGE');
  const boundary = randomUUID();
  const extra = await app.inject({ method: 'POST', url: `/api/v1/plugin-storage/${slug}/files`,
    headers: { ...headers(), 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="private.png"\r\nContent-Type: image/png\r\n\r\n`), await image(),
      Buffer.from(`\r\n--${boundary}\r\nContent-Disposition: form-data; name="owner"\r\n\r\n${other.user.id}\r\n--${boundary}--\r\n`)]) });
  expect(extra.statusCode, extra.body).toBe(413);
  expect(extra.json().error.code).toBe('PAYLOAD_TOO_LARGE');
  expect(await prisma.pluginFile.count({ where: { installationId, state: 'READY' } })).toBe(before);
});

it('rejects mislabeled active files and oversized streams before publishing references', async () => {
  for (const [bytes, type] of [[Buffer.from('<svg onload="alert(1)"/>'), 'image/png'], [Buffer.from('<html>active</html>'), 'text/plain'], [Buffer.from('MZexecutable'), 'text/plain']] as const) {
    expect((await upload(bytes, type)).statusCode).toBe(400);
  }
  expect((await upload(pluginVideo().subarray(0, -1), 'video/mp4')).statusCode).toBe(400);
  const service = new PluginStorageService(new LocalUploadedObjectStore(directory));
  async function* large() { for (let i = 0; i < 11; i++) yield Buffer.alloc(1024 * 1024); }
  await expect(service.put(authority(), large(), 'text/plain')).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
  expect(await prisma.pluginFile.count({ where: { installationId, state: 'RESERVED' } })).toBe(0);
});

for (const backend of ['local', 's3'] as const) it(`${backend}: partial writes, retries and late remote completion never publish or delete another namespace`, async () => {
  const store = backend === 'local' ? new LocalUploadedObjectStore(directory) : s3Store();
  await store.initialize();
  const otherKey = `private/another-installation/${randomUUID()}`;
  await store.put(otherKey, Buffer.from('preserve'), 'text/plain');
  let key = '', failedDelete = true;
  const failing: UploadedObjectStore = {
    initialize: () => store.initialize(), get: value => store.get(value), head: (value, signal) => store.head(value, signal), list: prefix => store.list(prefix), read: (value, max, signal) => store.read(value, max, signal),
    put: async (value, bytes, type, signal) => { key = value; await store.put(value, bytes.subarray(0, 3), type, signal); throw new Error('Connection lost after partial write'); },
    delete: async (value, signal) => { if (failedDelete) throw new Error('Temporary deletion outage'); await store.delete(value, signal); },
  };
  const service = new PluginStorageService(failing);
  await expect(service.put(authority(), Buffer.from('private text'), 'text/plain')).rejects.toThrow();
  const file = await prisma.pluginFile.findUniqueOrThrow({ where: { objectKey: key } });
  expect(file.state).toBe('DELETING');
  let abandoned: string | undefined, neighbour: string | undefined;
  if (backend === 'local') {
    abandoned = path.join(directory, key + '.' + randomUUID() + '.tmp');
    neighbour = path.join(path.dirname(abandoned), randomUUID() + '.' + randomUUID() + '.tmp');
    await fs.writeFile(abandoned, 'crashed local write');
    await fs.writeFile(neighbour, 'preserve staging');
  }
  await service.cleanup();
  expect((await prisma.pluginFileCleanup.findUniqueOrThrow({ where: { objectKey: key } })).lastError).toBe('UPLOAD_STORAGE_UNAVAILABLE');
  failedDelete = false;
  await prisma.pluginFileCleanup.update({ where: { objectKey: key }, data: { nextAttemptAt: new Date(0) } });
  await service.cleanup(); expect(await store.head(key)).toBeNull();
  expect(await prisma.pluginFile.findUnique({ where: { id: file.id } })).toBeNull();
  await store.put(key, Buffer.from('late remote completion'), 'text/plain');
  await prisma.pluginFileCleanup.update({ where: { objectKey: key }, data: { nextAttemptAt: new Date(0) } });
  await service.cleanup(); expect(await store.head(key)).toBeNull();
  expect((await store.get(otherKey))?.toString()).toBe('preserve');
  if (abandoned) {
    await expect(fs.stat(abandoned)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(neighbour!, 'utf8')).toBe('preserve staging');
  }
  await store.delete(otherKey, AbortSignal.timeout(5000));
});

it('S3 transport loss fails closed and recovers without reusing an object key', async () => {
  const relay = await tcpRelay(process.env.UPLOAD_S3_ENDPOINT!, 9000);
  const service = new PluginStorageService(s3Store(relay.url));
  try {
    relay.drop(); await expect(service.put(authority(), Buffer.from('transport failure'), 'text/plain')).rejects.toMatchObject({ code: 'UPLOAD_STORAGE_UNAVAILABLE' });
    relay.recover(); const file = await service.put(authority(), Buffer.from('transport recovered'), 'text/plain');
    expect((await service.get(authority(), file.reference)).toString()).toBe('transport recovered');
  } finally { await relay.close(); }
});

it('SDK rejects captured contexts, request owner overrides and aborted work', async () => {
  const storage = createStorageApi(installationId);
  await expect(storage.get(randomUUID())).rejects.toMatchObject({ code: 'PLUGIN_TASK_CLAIM_LOST' });
  const scope = { installationId, generation, zipHash, request: true, principal: { type: 'customer' as const, id: customer.user.id }, actorId: customer.user.id };
  await withTaskScope(scope, async () => {
    await expect(storage.put({ content: Buffer.from('hello'), contentType: 'text/plain', owner: { type: 'customer', id: other.user.id } })).rejects.toMatchObject({ code: 'PLUGIN_TASK_PRINCIPAL_OVERRIDE_FORBIDDEN' });
    const video = await storage.put({ content: pluginVideo(), contentType: 'video/mp4' });
    expect(Buffer.from(await storage.get(video.reference))).toEqual(pluginVideo());
    const file = await storage.put({ content: Buffer.from('trusted SDK'), contentType: 'text/plain' });
    expect(Buffer.from(await storage.get(file.reference)).toString()).toBe('trusted SDK');
    await expect(storage.get(file.reference, { signal: AbortSignal.abort() })).rejects.toThrow();
  });
});

it('concurrent reservations enforce principal quota and release unused reservation bytes', async () => {
  const service = new PluginStorageService(new LocalUploadedObjectStore(directory));
  const principalKey = { installationId, ownerType: 'CUSTOMER', ownerId: other.user.id };
  await prisma.pluginStorageQuota.upsert({ where: { installationId_ownerType_ownerId: principalKey }, create: { ...principalKey, usedBytes: 104857600n - BigInt(env.PLUGIN_UPLOAD_MAX_BYTES) }, update: { usedBytes: 104857600n - BigInt(env.PLUGIN_UPLOAD_MAX_BYTES), reservedBytes: 0 } });
  let release!: () => void; const barrier = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void; const started = new Promise<void>(resolve => { entered = resolve; });
  async function* slow() { entered(); await barrier; yield Buffer.from('race'); }
  const first = service.put(authority(other.user.id), slow(), 'text/plain');
  await started;
  await expect(service.put(authority(other.user.id), Buffer.from('second'), 'text/plain')).rejects.toMatchObject({ code: 'PLUGIN_STORAGE_QUOTA_EXCEEDED' });
  release(); const file = await first;
  const quota = await prisma.pluginStorageQuota.findUniqueOrThrow({ where: { installationId_ownerType_ownerId: principalKey } });
  expect(quota.reservedBytes).toBe(0n); expect(file.size).toBe(4);
  await prisma.pluginStorageQuota.update({ where: { installationId_ownerType_ownerId: principalKey }, data: { usedBytes: 4 } });
});

it('actual G1 claims bind storage, audit unbound repair owners and reject revoked execution', async () => {
  const installed = await prisma.pluginInstall.findUniqueOrThrow({ where: { slug } });
  const manifest = JSON.parse(JSON.stringify(installed.manifestJson));
  manifest.tasks = [{ name: 'storage-proof', version: 1, concurrency: 1, maxAttempts: 1, maxRuntimeSeconds: 30 }];
  manifest.repairBootstrap = { name: 'storage-proof', version: 1 };
  const packageBytes = await pageZip(pageFiles(manifest));
  const packageHash = createHash('sha256').update(packageBytes).digest('hex');
  await prisma.pluginInstall.update({ where: { slug }, data: { manifestJson: manifest, zipHash: packageHash, packageBlobs: { create: { zipHash: packageHash, bytes: packageBytes, sizeBytes: packageBytes.length } } } });
  const admitted = await app.inject({ method: 'POST', url: `/api/v1/extensions/plugin/${slug}/instances/${installationId}/repair-bootstrap`, headers: { authorization: `Bearer ${admin.token}` }, payload: { idempotencyKey: randomUUID(), reason: 'STORAGE_REPAIR' } });
  expect(admitted.statusCode, admitted.body).toBe(200);
  const task = admitted.json().data;
  const unregistered = await createUserWithToken();
  const foreignInstallation = await prisma.pluginInstallation.create({ data: { pluginSlug: slug, instanceKey: `other-${randomUUID().slice(0, 8)}`, enabled: true } });
  let completed = false;
  const worker = new PluginTaskWorker({ installationIds: [installationId], execute: async () => {
    const storage = createStorageApi(installationId);
    await expect(storage.put({ content: Buffer.from('unregistered'), contentType: 'text/plain', owner: { type: 'customer', id: unregistered.user.id } })).rejects.toMatchObject({ code: 'PLUGIN_TASK_PRINCIPAL_NOT_ALLOWED' });
    await recordTaskPrincipal(foreignInstallation.id, unregistered.user);
    await expect(storage.put({ content: Buffer.from('foreign installation'), contentType: 'text/plain', owner: { type: 'customer', id: unregistered.user.id } })).rejects.toMatchObject({ code: 'PLUGIN_TASK_PRINCIPAL_NOT_ALLOWED' });
    await prisma.user.update({ where: { id: other.user.id }, data: { isActive: false } });
    try { await expect(storage.put({ content: Buffer.from('inactive'), contentType: 'text/plain', owner: { type: 'customer', id: other.user.id } })).rejects.toMatchObject({ code: 'PLUGIN_TASK_PRINCIPAL_NOT_ALLOWED' }); }
    finally { await prisma.user.update({ where: { id: other.user.id }, data: { isActive: true } }); }
    const owner = { type: 'customer' as const, id: customer.user.id };
    async function* content() { owner.id = other.user.id; yield Buffer.from('repair output'); }
    const file = await storage.put({ content: content(), contentType: 'text/plain', owner });
    expect((await prisma.pluginFile.findUniqueOrThrow({ where: { id: file.reference } })).ownerId).toBe(customer.user.id);
    owner.id = customer.user.id;
    expect(Buffer.from(await storage.get(file.reference, { owner })).toString()).toBe('repair output');
    await prisma.pluginTask.update({ where: { id: task.id }, data: { leaseUntil: new Date(0) } });
    await expect(storage.get(file.reference, { owner })).rejects.toMatchObject({ code: 'PLUGIN_TASK_CLAIM_LOST' });
    completed = true;
    return {};
  } });
  try { await worker.tick(); await worker.drain(); expect(completed).toBe(true); }
  finally {
    await worker.drain();
    await prisma.pluginTaskExecutionSlot.deleteMany({ where: { installationId } });
    await prisma.pluginTask.deleteMany({ where: { installationId } });
    await prisma.pluginInstall.update({ where: { slug }, data: { manifestJson: installed.manifestJson!, zipHash: installed.zipHash } });
    await prisma.pluginInstallation.delete({ where: { id: foreignInstallation.id } });
    await prisma.user.delete({ where: { id: unregistered.user.id } });
  }
  expect(await prisma.adminAuditEvent.count({ where: { action: 'PLUGIN_STORAGE_PRINCIPAL_BOUND', targetId: task.id } })).toBeGreaterThan(0);
});

it('administrator uploads remain administrator-owned and generation purge revokes every grant', async () => {
  const adminSession = await issue(admin, 'admin');
  const uploaded = await upload(await image(), 'image/png', adminSession.pluginToken);
  expect(uploaded.statusCode, uploaded.body).toBe(200);
  const reference = uploaded.json().data.reference;
  expect((await prisma.pluginFile.findUniqueOrThrow({ where: { id: reference } })).ownerType).toBe('ADMIN');
  const result = await app.inject({ method: 'POST', url: `/api/v1/plugin-storage/${slug}/files/${reference}/read-url`, headers: { origin: 'null', authorization: `Bearer ${adminSession.pluginToken}` } });
  expect(result.statusCode, result.body).toBe(200);
  const url = result.json().data.url;
  await prisma.$transaction(tx => PluginStorageService.purgeInstallation(tx, installationId, admin.user.id));
  expect((await app.inject(url)).statusCode).toBe(404);
  expect(await prisma.pluginFileCleanup.count({ where: { installationId } })).toBeGreaterThan(0);
});

it('hands off a private video only between live, mutually authorized installations for the same administrator', async () => {
  const second = await createUserWithToken({ role: 'ADMIN' });
  const sourceSlug = 'storage-offer-fixture', targetSlug = 'storage-receive-fixture';
  const ids: string[] = [];
  async function install(pluginSlug: string, action: string) {
    const manifest = pageManifest(pluginSlug);
    delete manifest.serviceDependencies; delete manifest.services; delete manifest.tasks;
    manifest.adminActions = [action];
    const bytes = await pageZip(pageFiles(manifest));
    const hash = createHash('sha256').update(bytes).digest('hex');
    await prisma.pluginInstall.create({ data: { slug: pluginSlug, name: manifest.name, version: manifest.version,
      manifestJson: JSON.parse(JSON.stringify(manifest)), zipHash: hash, source: 'local-zip', entryModule: manifest.entryModule,
      packageBlobs: { create: { zipHash: hash, bytes, sizeBytes: bytes.length } } } });
    const row = await prisma.pluginInstallation.create({ data: { pluginSlug, instanceKey: 'default', grantedPermissions: ['actions:' + action] } });
    ids.push(row.id);
    for (const actor of [admin, second]) {
      await recordTaskPrincipal(row.id, actor.user);
      await prisma.pluginActionGrant.create({ data: { installationId: row.id, principalId: actor.user.id, action, grantedBy: admin.user.id } });
    }
    const api = createStorageApi(row.id);
    const run = <T>(fn: () => Promise<T>, actor = admin, request = true) => withTaskScope({
      installationId: row.id, generation: row.protectionGeneration, zipHash: hash, request,
      actorId: actor.user.id, principal: { type: 'admin', id: actor.user.id },
    }, fn);
    return { id: row.id, api, transfer: api.handoffs!, run };
  }
  try {
    const source = await install(sourceSlug, 'storage.offer');
    const target = await install(targetSlug, 'storage.receive');
    expect(source.transfer.version).toBe(1);
    const file = await source.run(() => source.api.put({ content: pluginVideo(), contentType: 'video/mp4' }));
    const offer = () => source.transfer.offer({ reference: file.reference, targetSlug });
    await expect(offer()).rejects.toHaveProperty('code', 'PLUGIN_TASK_CLAIM_LOST');
    await expect(source.run(offer, admin, false)).rejects.toHaveProperty('code', 'FORBIDDEN');
    await expect(source.run(offer, second)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
    const { id } = await source.run(offer);
    expect(await source.run(offer)).toEqual({ id });
    const list = () => target.transfer.list({ sourceSlug });
    const copy = () => target.transfer.copy({ sourceSlug, id });
    const ack = () => target.transfer.acknowledge({ sourceSlug, id });
    expect(await target.run(list)).toEqual({ items: [{ id, createdAt: expect.any(String),
      sha256: file.sha256, size: file.size, contentType: 'video/mp4' }] });
    expect(await target.run(list, second)).toEqual({ items: [] });
    await expect(target.run(copy, second)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
    await expect(target.run(ack)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
    await expect(target.run(() => target.api.get(file.reference))).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');

    for (const [endpoint, action] of [[source, 'storage.offer'], [target, 'storage.receive']] as const) {
      const key = { installationId: endpoint.id, principalId: admin.user.id, action };
      await prisma.pluginActionGrant.deleteMany({ where: key });
      await expect(target.run(copy)).rejects.toHaveProperty('code', 'FORBIDDEN');
      await prisma.pluginActionGrant.create({ data: { ...key, grantedBy: admin.user.id } });
    }
    await prisma.pluginInstallation.update({ where: { id: source.id }, data: { instanceKey: 'different' } });
    await expect(target.run(copy)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
    await prisma.pluginInstallation.update({ where: { id: source.id }, data: { instanceKey: 'default' } });

    const quota = { installationId: target.id, ownerType: 'ADMIN', ownerId: admin.user.id };
    await prisma.pluginStorageQuota.create({ data: { ...quota, usedBytes: 104857600n } });
    await expect(target.run(copy)).rejects.toHaveProperty('code', 'PLUGIN_STORAGE_QUOTA_EXCEEDED');
    expect(await prisma.pluginFileOperation.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: 'OFFERED' });
    // A terminated worker's expired lease is reclaimable.
    await prisma.pluginFileOperation.update({ where: { id }, data: {
      status: 'COPYING', result: { token: randomUUID(), until: Date.now() - 60_000 },
    } });
    // Exactly one reservation fits. A concurrent process must wait for the
    // receipt rather than attempt a second reservation against this quota.
    const baseline = 104857600n - BigInt(env.PLUGIN_UPLOAD_MAX_BYTES);
    await prisma.pluginStorageQuota.updateMany({ where: quota, data: { usedBytes: baseline } });
    const independent = createStorageApi(target.id).handoffs!;
    const [first, retried] = await Promise.all([target.run(copy), target.run(() => independent.copy({ sourceSlug, id }))]);
    expect(first).toEqual(retried);
    expect(first.reference).not.toBe(file.reference);
    expect(await prisma.pluginStorageQuota.findFirstOrThrow({ where: quota })).toMatchObject({
      usedBytes: baseline + BigInt(file.size), reservedBytes: 0n,
    });

    // Deletion before retain must not strand the offer behind a stale receipt.
    await prisma.pluginInstallation.update({ where: { id: target.id },
      data: { grantedPermissions: ['actions:storage.receive', 'actions:storage.delete'] } });
    await prisma.pluginActionGrant.create({ data: { installationId: target.id, principalId: admin.user.id,
      action: 'storage.delete', grantedBy: admin.user.id } });
    await target.run(() => target.api.delete(first.reference, { idempotencyKey: id }));
    await new PluginStorageService().cleanup();
    const copied = await target.run(copy);
    expect(copied.reference).not.toBe(first.reference);
    expect(await target.run(copy)).toEqual(copied);
    expect(await prisma.pluginFile.count({ where: { installationId: target.id, state: 'READY' } })).toBe(1);
    expect(Buffer.from(await target.run(() => target.api.get(copied.reference)))).toEqual(pluginVideo());
    await expect(target.run(ack)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
    await target.run(() => target.api.retain(copied.reference, 'fixture:retained'));
    await expect(target.run(ack, second)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
    await target.run(ack);
    await target.run(ack);
    expect(await target.run(list)).toEqual({ items: [] });
    await expect(target.run(copy)).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');

    // An existing retained duplicate can be acknowledged without another copy.
    const duplicate = await source.run(offer);
    await target.run(() => target.transfer.acknowledge({ sourceSlug, id: duplicate.id }));
    const expired = await source.run(offer);
    await prisma.pluginFileOperation.update({ where: { id: expired.id }, data: { createdAt: new Date(Date.now() - 86_401_000) } });
    await expect(target.run(() => target.transfer.copy({ sourceSlug, id: expired.id }))).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
    expect(await target.run(list)).toEqual({ items: [] });
    const stale = await source.run(offer);
    await prisma.pluginInstallation.update({ where: { id: source.id }, data: { protectionGeneration: { increment: 1 } } });
    await expect(target.run(() => target.transfer.copy({ sourceSlug, id: stale.id }))).rejects.toHaveProperty('code', 'PLUGIN_FILE_NOT_FOUND');
  } finally {
    const where = { installationId: { in: ids } };
    await prisma.pluginFileReference.deleteMany({ where });
    for (const id of ids) await prisma.$transaction(tx => PluginStorageService.purgeInstallation(tx, id, 'test'));
    await new PluginStorageService().cleanup();
    await prisma.pluginFileOperation.deleteMany({ where });
    await prisma.pluginActionGrant.deleteMany({ where });
    await prisma.pluginFileCleanup.deleteMany({ where });
    await prisma.pluginFile.deleteMany({ where });
    await prisma.pluginInstall.deleteMany({ where: { slug: { in: [sourceSlug, targetSlug] } } });
  }
}, 30_000);
