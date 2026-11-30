/**
 * The storefront's own server code reads a theme's feeds from the storefront's own address
 * (lib/seo/dynamic-pages.ts). Behind the passphrase gate those reads arrive as strangers, so
 * they carry the gate's cookie: the same one a visitor holds after typing the passphrase.
 *
 * It is made from the passphrase binding, which only the worker has (OpenNext exposes the
 * worker's bindings to the storefront's server code). Anywhere else — another runtime, a test,
 * a public storefront — nothing is added and the read goes as it did.
 */
import { GATE_COOKIE, accessTicket, readPassphrase, type PassphraseBinding } from './private-storefront';

let header: Promise<Record<string, string>> | null = null;

/** The header to send with a read from the storefront's own address; empty when there is no gate. */
export function gateCookieHeader(): Promise<Record<string, string>> {
  if (!header) {
    header = (async () => {
      try {
        const { getCloudflareContext } = await import('@opennextjs/cloudflare');
        const env = getCloudflareContext().env as { SHOP_ACCESS_PASSWORD?: PassphraseBinding } | undefined;
        const passphrase = await readPassphrase(env?.SHOP_ACCESS_PASSWORD);
        return passphrase ? { cookie: `${GATE_COOKIE}=${await accessTicket(passphrase)}` } : {};
      } catch {
        return {};
      }
    })();
  }
  return header;
}
