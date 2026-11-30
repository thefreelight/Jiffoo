/**
 * A storefront that is for one reader, or a few.
 *
 * When a deployment sets `SHOP_ACCESS_PASSWORD`, nothing is served — not a page, not a theme
 * asset from the library, not the API — until the request carries the cookie this module gives
 * for that passphrase. A visitor types the passphrase once; the cookie lasts a year. Without
 * the setting the storefront is public and nothing here runs.
 *
 * This runs in the worker entry, ahead of the theme assets and the API proxy, so it covers
 * everything the worker answers. It is a shared secret, not an account: for a reader, a preview,
 * or a site whose text is not for the public.
 *
 * The passphrase reaches the worker either as a plain variable or, the usual way, as a secret
 * bound from the Secrets Store — which is a binding the worker reads when it needs the value,
 * not the value itself.
 */

/** The cookie a visitor holds after typing the passphrase; the storefront's own server code uses it too (gate-cookie.ts). */
export const GATE_COOKIE = 'shop_access';
/** A year, in seconds: a reader signs in once per browser. */
const MAX_AGE = 60 * 60 * 24 * 365;
/** A passphrase is a line of text, not a body: anything longer is not read further. */
const BODY_LIMIT = 4096;

const NO_STORE = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' };

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** How the passphrase reaches the worker: a plain variable, or a secret bound from the Secrets Store. */
export type PassphraseBinding = string | { get(): Promise<string> } | undefined;

/**
 * The passphrase as text. An empty setting is no passphrase (the storefront is public). A secret
 * that cannot be read is never treated as empty: that would open the gate. Until it can be read,
 * the gate stays shut for everyone.
 */
export async function readPassphrase(binding: PassphraseBinding): Promise<string> {
  if (!binding) return '';
  if (typeof binding === 'string') return binding.trim();
  try {
    return (await binding.get()).trim();
  } catch {
    return crypto.randomUUID();
  }
}

/** What the cookie holds for a passphrase: a hash of it, so the passphrase itself never leaves the worker. */
export function accessTicket(passphrase: string): Promise<string> {
  return sha256(`jiffoo-shop-access:${passphrase}`);
}

/** Whether two digests are equal, in time that does not depend on where they differ. */
function sameDigest(a: string, b: string): boolean {
  let difference = a.length ^ b.length;
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    difference |= (a.charCodeAt(index) || 0) ^ (b.charCodeAt(index) || 0);
  }
  return difference === 0;
}

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const separator = part.indexOf('=');
    if (separator > 0 && part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return null;
}

function prefersChinese(request: Request): boolean {
  return /\bzh\b/i.test(request.headers.get('accept-language') ?? '');
}

function acceptsHtml(request: Request): boolean {
  return (request.headers.get('accept') ?? '').includes('text/html');
}

/** The one page a visitor sees before the gate is open. It carries its own few styles and no storefront code. */
function accessPage(request: Request, wrong: boolean): Response {
  const zh = prefersChinese(request);
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const action = escape(new URL(request.url).pathname + new URL(request.url).search);
  const html = `<!doctype html>
<html lang="${zh ? 'zh-Hans' : 'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${zh ? '私人站点' : 'Private site'}</title>
<style>
  html, body { height: 100%; margin: 0; }
  body { display: grid; place-items: center; padding: 24px; background: #f6f3ec; color: #1d1e23; font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif; }
  main { width: min(360px, 100%); padding: 28px; border: 1px solid #e5dfd3; border-radius: 16px; background: #fffdf8; box-shadow: 0 12px 32px rgba(60, 45, 20, 0.08); }
  h1 { margin: 0 0 8px; font-size: 20px; }
  p { margin: 0 0 16px; color: #5c606b; font-size: 14px; }
  label { display: block; margin-bottom: 6px; color: #777b86; font-size: 13px; font-weight: 600; }
  input { width: 100%; box-sizing: border-box; height: 44px; padding: 0 12px; border: 1px solid #d2c9b8; border-radius: 10px; background: transparent; color: inherit; font: inherit; }
  input:focus { outline: none; border-color: #b9432a; box-shadow: 0 0 0 3px rgba(185, 67, 42, 0.12); }
  button { width: 100%; height: 44px; margin-top: 14px; border: 0; border-radius: 10px; background: #b9432a; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
  button:hover { background: #9c351f; }
  .error { margin-top: 12px; color: #9c351f; font-size: 13px; }
</style>
</head>
<body>
<main>
  <h1>${zh ? '私人站点' : 'Private site'}</h1>
  <p>${zh ? '这个站点只对收到口令的人开放。请输入访问口令。' : 'This site is open only to those it was shared with. Enter the passphrase.'}</p>
  <form method="post" action="${action}">
    <label for="access">${zh ? '访问口令' : 'Passphrase'}</label>
    <input id="access" name="access" type="password" autocomplete="current-password" autofocus required>
    <button type="submit">${zh ? '进入' : 'Continue'}</button>
  </form>
  ${wrong ? `<p class="error" role="alert">${zh ? '口令不对，请再试一次。' : 'That passphrase is not right. Try again.'}</p>` : ''}
</main>
</body>
</html>`;
  return new Response(html, {
    status: wrong ? 401 : 200,
    headers: {
      ...NO_STORE,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

/** The passphrase a form sent, or null when the request is not that form. */
async function submittedPassphrase(request: Request): Promise<string | null> {
  if (request.method !== 'POST') return null;
  if (!(request.headers.get('content-type') ?? '').toLowerCase().includes('application/x-www-form-urlencoded')) return null;
  if (Number(request.headers.get('content-length') ?? 0) > BODY_LIMIT) return '';
  const body = await request.text();
  // Trimmed as the passphrase is: a pasted line may carry a newline.
  return body.length > BODY_LIMIT ? '' : (new URLSearchParams(body).get('access') ?? '').trim();
}

/**
 * The response to send instead, or null to let the request through.
 * A request that carries the cookie passes; a form with the right passphrase is answered with
 * the cookie and a redirect back to what was asked for; anything else meets the gate.
 */
export async function privateStorefront(request: Request, binding: PassphraseBinding): Promise<Response | null> {
  const passphrase = await readPassphrase(binding);
  if (!passphrase) return null;
  const ticket = await accessTicket(passphrase);
  const presented = readCookie(request, GATE_COOKIE);
  if (presented !== null && sameDigest(presented, ticket)) return null;

  const offered = await submittedPassphrase(request);
  if (offered !== null) {
    if (await sameDigest(await sha256(offered), await sha256(passphrase))) {
      return new Response(null, {
        status: 303,
        headers: {
          ...NO_STORE,
          location: request.url,
          'set-cookie': `${GATE_COOKIE}=${ticket}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${MAX_AGE}`,
        },
      });
    }
    return accessPage(request, true);
  }

  if (acceptsHtml(request)) return accessPage(request, false);
  return new Response('Sign in to view this site.\n', { status: 401, headers: { ...NO_STORE, 'content-type': 'text/plain; charset=utf-8' } });
}
