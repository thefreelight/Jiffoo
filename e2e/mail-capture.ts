import { readFile } from 'node:fs/promises';
import type { APIRequestContext, Page } from '@playwright/test';
import { ownerEmail } from './helpers';

const fixture = 'e2e-mail-capture';
const original = 'console-email';

async function request<T>(client: APIRequestContext, path: string, method: string, data?: unknown, token?: string): Promise<T> {
  const response = await client.fetch(`http://127.0.0.1:3001/api/v1${path}`, {
    method, data, headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok()) throw new Error(`E2E mail setup: ${method} ${path} returned ${response.status()}`);
  return (await response.json()).data;
}

async function ownerToken(client: APIRequestContext, password: string) {
  return (await request<{ token: string }>(client, '/auth/login', 'POST', { email: ownerEmail, password, surface: 'admin' })).token;
}

type Instance = { installationId: string; instanceKey: string; enabled: boolean };

function instances(client: APIRequestContext, slug: string, token: string) {
  return request<{ items: Instance[] }>(client, `/extensions/plugin/${slug}/instances`, 'GET', undefined, token);
}

async function setEnabled(client: APIRequestContext, slug: string, enabled: boolean, token: string) {
  const current = (await instances(client, slug, token)).items.find(item => item.instanceKey === 'default');
  if (!current) throw new Error('E2E mail provider instance is missing');
  if (current.enabled === enabled) return;
  const confirmation = enabled ? undefined : (await request<{ disableConfirmation: string }>(
    client, `/extensions/plugin/${slug}/disable-impact`, 'GET', undefined, token,
  )).disableConfirmation;
  const updated = await request<Instance>(client, `/extensions/plugin/${slug}/instances/${current.installationId}`,
    'PATCH', { enabled, ...(confirmation ? { confirmation } : {}) }, token);
  if (updated.enabled !== enabled) throw new Error('E2E mail provider did not change state');
}

async function installCapture(client: APIRequestContext, token: string) {
  const response = await fetch('http://127.0.0.1:3010/packages/e2e-mail-capture-1.0.0.zip');
  if (!response.ok) throw new Error('The signed E2E mail provider was unavailable');
  const file = { name: `${fixture}.zip`, mimeType: 'application/zip', buffer: Buffer.from(await response.arrayBuffer()) };
  const headers = { authorization: `Bearer ${token}` };
  const preview = await client.post('http://127.0.0.1:3001/api/v1/extensions/plugin/preview', { headers, multipart: { file } });
  if (!preview.ok()) throw new Error(`E2E mail package preview returned ${preview.status()}`);
  const prepared = (await preview.json()).data;
  if (prepared.package.slug !== fixture || prepared.package.trust !== 'signed' || prepared.requiresUnsignedConfirmation) {
    throw new Error('E2E mail provider must be signed by the test publisher');
  }
  const installation = await client.post('http://127.0.0.1:3001/api/v1/extensions/plugin/install', {
    headers, multipart: { previewToken: prepared.previewToken, confirmMigrations: 'true', file },
  });
  if (installation.status() !== 202) throw new Error(`E2E mail package installation returned ${installation.status()}`);
  const { operationId } = (await installation.json()).data as { operationId: string };
  const deadline = Date.now() + 30_000;
  let cursor = '';
  do {
    const state = await request<{ terminal: boolean; phase: string; committedPrefix: number }>(
      client, `/extensions/plugin/operations/${operationId}?wait=true${cursor}`, 'GET', undefined, token);
    if (state.terminal) {
      if (state.phase !== 'SUCCESS') throw new Error('E2E mail provider installation failed');
      return;
    }
    cursor = `&phase=${encodeURIComponent(state.phase)}&committedPrefix=${state.committedPrefix}`;
  } while (Date.now() < deadline);
  throw new Error('E2E mail provider installation did not complete');
}

export async function withMailCapture(client: APIRequestContext, initialPassword: string,
  flow: () => Promise<void>, newPassword?: string) {
  if (!process.env.JIFFOO_E2E_MAILBOX || process.env.EXTENSION_TEST_SIGNING_MODE !== 'true') {
    throw new Error('Run the mail flow with the isolated E2E runner');
  }
  let token = await ownerToken(client, initialPassword);
  await installCapture(client, token);
  try {
    await setEnabled(client, fixture, true, token);
    await setEnabled(client, original, false, token);
    await flow();
  } finally {
    // Password recovery revokes the setup session. Restore the original
    // provider with the new credential if the recovery reached that point.
    if (newPassword) {
      try { token = await ownerToken(client, newPassword); }
      catch { token = await ownerToken(client, initialPassword); }
    }
    await setEnabled(client, original, true, token);
    await setEnabled(client, fixture, false, token);
    await request(client, `/extensions/plugin/${fixture}`, 'DELETE', undefined, token);
    await request(client, `/extensions/plugin/${fixture}/purge`, 'DELETE', { confirmationSlug: fixture }, token);
  }
}

export async function deliveredLink(path: '/en/auth/reset-password' | '/zh-Hans/verify-email', afterLink?: string) {
  const mailbox = process.env.JIFFOO_E2E_MAILBOX;
  if (!mailbox) throw new Error('E2E mail capture was not configured');
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    let contents: string;
    try { contents = await readFile(mailbox, 'utf8'); }
    catch { throw new Error('The private E2E mail capture is not readable'); }
    // A read can overlap the last write. Only parse complete records.
    for (const line of contents.split('\n').slice(0, -1).reverse()) {
      let message: { path?: string; url?: string };
      try { message = JSON.parse(line); }
      catch { throw new Error('Invalid private E2E mail capture record'); }
      if (message.path === path && message.url && message.url !== afterLink) return message.url;
    }
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  throw new Error(`The private E2E mail capture did not receive ${path}`);
}

export async function visitDeliveredLink(page: Page, href: string) {
  try { await page.goto(href); }
  catch { throw new Error('Could not open the delivered identity link'); }
}
