/* The brand's own site. This mall lives on a subdomain of it (esim.bokmoo.com), and there the logo is the way
   back to the brand's home page, in the visitor's language — it used to ask for the mall's own home, which is
   the page the visitor is already on, so nothing happened. Anywhere else the mall is shown — previews, another
   host — the logo stays what it was. */
const OFFICIAL_HOME = 'https://bokmoo.com';

/** The brand's home page in the storefront's language when `hostname` is a subdomain of the brand's domain; otherwise null. */
export function officialHomeHref(hostname: string, locale: string | undefined): string | null {
  return hostname.endsWith('.bokmoo.com') ? `${OFFICIAL_HOME}/${locale || 'en'}` : null;
}
