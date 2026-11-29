import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The gf.jiffoo.com reading site's storefront worker. The theme is served as a
 * packaged runtime from the official extensions repository and is not part of
 * this build, so the worker config is where the deployment says which theme it
 * pins, what it indexes and what it lets a search engine see. The pinned
 * version and the SEO declaration are copied here from the theme's manifest
 * when it is published.
 */
const SLUG = 'article-portal';
const CONFIG = 'wrangler.gf.toml';
const read = () => readFileSync(resolve(process.cwd(), CONFIG), 'utf8');

/** The flat `[vars]` block of a wrangler file: name → literal value. */
function varsOf(text: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const match = line.match(/^([A-Z0-9_]+) = (".*"|'[^']*')\s*$/);
    if (match) vars[match[1]] = match[2].slice(1, -1);
  }
  return vars;
}

describe('gf reading site storefront worker', () => {
  const config = read();
  const vars = varsOf(config);

  it('pins the article portal theme, at one published version, on the site’s own core API', () => {
    expect(vars.THEME_SLUG_PIN).toBe(SLUG);
    expect(vars.NEXT_PUBLIC_FALLBACK_THEME_SLUG).toBe(SLUG);
    // A published version of the theme: three numbers, no range.
    expect(vars.THEME_VERSION_PIN).toMatch(/^\d+\.\d+\.\d+$/);
    expect(vars.NEXT_PUBLIC_FALLBACK_THEME_VERSION).toBe(vars.THEME_VERSION_PIN);
    expect(vars.API_SERVICE_URL).toBe('https://gf-api.jiffoo.com');
  });

  it('carries the theme’s SEO declaration for every page the storefront routes', () => {
    // Copied from the theme manifest's `x-jiffoo-seo` by whoever deploys it.
    const declaration = JSON.parse(vars.SHOP_THEME_SEO) as Record<string, unknown>;
    expect(declaration.slug).toBe(SLUG);
    for (const locale of ['en', 'zh-Hans']) {
      expect((declaration.default as Record<string, { title: string }>)[locale]?.title).toBeTruthy();
    }
    const pages = Object.keys(declaration.pages as object);
    for (const page of ['home', 'articles', 'credits', 'help', 'contact', 'privacy', 'terms']) expect(pages, page).toContain(page);
    expect(declaration.dynamicPages).toEqual([expect.objectContaining({ path: '/articles/:id', items: 'articles', idField: 'id' })]);
    // A worker variable is capped at 5 KB.
    expect(vars.SHOP_THEME_SEO.length).toBeLessThan(4096);
  });

  it('is a Chinese-only storefront kept out of search indexes, on its own domain and bucket', () => {
    expect(vars.SHOP_NOINDEX).toBe('1');
    expect(vars.NEXT_PUBLIC_FALLBACK_SUPPORTED_LOCALES).toBe('zh-Hans');
    expect(vars.NEXT_PUBLIC_FALLBACK_DEFAULT_LOCALE).toBe('zh-Hans');
    expect(config).toMatch(/^pattern = "gf\.jiffoo\.com"$/m);
    expect(config).toMatch(/bucket_name = "gf-production-theme-assets"/);
    expect(config).toMatch(/^name = "gf-production-shop"$/m);
    expect(config).toMatch(/service = "gf-production-shop"/);
  });

  it('is a private storefront: nothing is served before its passphrase, from a secret the worker binds by name', () => {
    expect(config).toMatch(/^binding = "SHOP_ACCESS_PASSWORD"$/m);
    expect(config).toMatch(/^secret_name = "gf_shop_access_password"$/m);
    expect(config).toMatch(/^\[\[secrets_store_secrets\]\]$/m);
    // The passphrase itself is nowhere in the repository.
    expect(config).not.toMatch(/^SHOP_ACCESS_PASSWORD = "/m);
  });

  it('is built with webpack and deployed with this config', () => {
    const scripts = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')).scripts as Record<string, string>;
    expect(scripts['workers:build:gf']).toContain('API_SERVICE_URL=https://gf-api.jiffoo.com');
    expect(scripts['workers:build:gf']).toContain('next build --webpack');
    expect(scripts['workers:build:gf']).toContain('wrangler.gf.toml');
    expect(scripts['workers:deploy:gf']).toContain('wrangler.gf.toml');
  });
});
