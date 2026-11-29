import { describe, expect, it } from 'vitest';
import { accessTicket, privateStorefront } from '@/lib/cloudflare/private-storefront';

/**
 * A storefront behind a passphrase: nothing is served until the request carries
 * the cookie the gate gives for that passphrase — not a page, not a theme asset,
 * not the API.
 */

const SECRET = 'river-lantern-otter-42';
const SITE = 'https://reader.example/zh-Hans/articles/532';
const html = (headers: Record<string, string> = {}) => new Request(SITE, { headers: { accept: 'text/html,application/xhtml+xml', 'accept-language': 'zh-CN,zh;q=0.9', ...headers } });
const form = (access: string) =>
  new Request(SITE, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'accept': 'text/html', 'accept-language': 'zh-CN' },
    body: new URLSearchParams({ access }).toString(),
  });

describe('a storefront without a passphrase', () => {
  it('is public: nothing stands in the way of any request', async () => {
    expect(await privateStorefront(html(), undefined)).toBeNull();
    expect(await privateStorefront(form('anything'), '')).toBeNull();
  });
});

describe('a storefront behind a passphrase', () => {
  it('shows a visitor the gate instead of the page, and keeps it out of every index', async () => {
    const response = (await privateStorefront(html(), SECRET))!;
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
    const body = await response.text();
    expect(body).toContain('私人站点');
    expect(body).toContain('<meta name="robots" content="noindex, nofollow">');
    // The form comes back to what was asked for, and loads nothing from anywhere.
    expect(body).toContain(`action="/zh-Hans/articles/532"`);
    expect(body).toContain('type="password"');
    expect(body).not.toContain(SECRET);
  });

  it('speaks English to a visitor who does not read Chinese', async () => {
    const response = (await privateStorefront(html({ 'accept-language': 'en-US,en;q=0.9' }), SECRET))!;
    expect(await response.text()).toContain('Private site');
  });

  it('answers anything that is not a page with a plain refusal', async () => {
    const asset = await privateStorefront(new Request('https://reader.example/extensions/themes/shop/article-portal/data/articles.json'), SECRET);
    expect(asset?.status).toBe(401);
    expect(asset?.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(await asset?.text()).toContain('Sign in');
  });

  it('lets the right passphrase in, with a cookie that lasts a year and carries a hash, not the secret', async () => {
    const response = (await privateStorefront(form(SECRET), SECRET))!;
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(SITE);
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^shop_access=[0-9a-f]{64}; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=31536000$/);
    expect(cookie).not.toContain(SECRET);
    expect(cookie).toContain(await accessTicket(SECRET));
  });

  it('does not let a wrong passphrase in, and does not say more than that', async () => {
    const response = (await privateStorefront(form('river-lantern-otter-43'), SECRET))!;
    expect(response.status).toBe(401);
    expect(response.headers.get('set-cookie')).toBeNull();
    const body = await response.text();
    expect(body).toContain('口令不对');
    expect(body).not.toContain(SECRET);
  });

  it('lets a request with the cookie through, and only with this passphrase’s cookie', async () => {
    const ticket = await accessTicket(SECRET);
    expect(await privateStorefront(html({ cookie: `other=x; shop_access=${ticket}; more=y` }), SECRET)).toBeNull();
    expect(await privateStorefront(new Request('https://reader.example/api/v1/store/context', { headers: { cookie: `shop_access=${ticket}` } }), SECRET)).toBeNull();
    // Another deployment's passphrase gives another cookie, and a made-up one is refused.
    expect((await privateStorefront(html({ cookie: `shop_access=${await accessTicket('another secret')}` }), SECRET))?.status).toBe(200);
    expect((await privateStorefront(html({ cookie: 'shop_access=deadbeef' }), SECRET))?.status).toBe(200);
  });

  it('treats a form of anything else, or too long a body, as a wrong passphrase', async () => {
    const json = new Request(SITE, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/html' }, body: JSON.stringify({ access: SECRET }) });
    expect((await privateStorefront(json, SECRET))?.status).toBe(200);
    const huge = new Request(SITE, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'content-length': '999999' }, body: new URLSearchParams({ access: SECRET }).toString() });
    expect((await privateStorefront(huge, SECRET))?.status).toBe(401);
  });
});

describe('the passphrase as the worker receives it', () => {
  it('reads a secret bound from the Secrets Store the same as a plain variable', async () => {
    const binding = { get: async () => `  ${SECRET}\n` };
    const ticket = await accessTicket(SECRET);
    expect((await privateStorefront(html(), binding))?.status).toBe(200);
    const response = (await privateStorefront(form(`  ${SECRET}  `), binding))!;
    expect(response.status).toBe(303);
    expect(response.headers.get('set-cookie')).toContain(`shop_access=${ticket}`);
    expect(await privateStorefront(html({ cookie: `shop_access=${ticket}` }), binding)).toBeNull();
  });

  it('is public when the secret is empty, and shut for everyone when it cannot be read', async () => {
    expect(await privateStorefront(html(), { get: async () => '   ' })).toBeNull();
    const failing = { get: async () => { throw new Error('Secrets Store is unreachable'); } };
    expect((await privateStorefront(html(), failing))?.status).toBe(200);
    expect((await privateStorefront(form(SECRET), failing))?.status).toBe(401);
    expect(await privateStorefront(html({ cookie: `shop_access=${await accessTicket(SECRET)}` }), failing)).not.toBeNull();
  });
});
