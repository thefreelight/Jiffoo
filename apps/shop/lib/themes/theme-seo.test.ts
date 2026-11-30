/**
 * Page metadata declared by theme packs (lib/themes/theme-seo.ts) — uses the real modules.
 */
import { describe, expect, it } from 'vitest';
import bokmooRouteManifest from '@shop-themes/bokmoo/theme-pack/theme.json';
import esimRouteManifest from '@shop-themes/esim/theme-pack/theme.json';
import { DEFAULT_THEME_SEO_ROUTE, getDeclaredThemeSeo } from '@/lib/themes/theme-seo';
import { getThemeMeta } from '@/lib/themes/registry';

const declared = esimRouteManifest['x-jiffoo-seo'];
const bokmooDeclared = bokmooRouteManifest['x-jiffoo-seo'];

describe('declared theme page metadata', () => {
  it('exposes the default under its own key, next to exactly what the eSIM pack declares per route', () => {
    expect(getDeclaredThemeSeo('esim')).toEqual({ [DEFAULT_THEME_SEO_ROUTE]: declared.default, ...declared.pages });
    expect(DEFAULT_THEME_SEO_ROUTE).toBe('default');
  });

  it('exposes only complete locale entries', () => {
    for (const [target, locales] of Object.entries(getDeclaredThemeSeo('esim') ?? {})) {
      expect(locales.en, target).toBeDefined();
      for (const [locale, entry] of Object.entries(locales)) {
        expect(typeof entry?.title, `${target} ${locale} title`).toBe('string');
        expect(typeof entry?.description, `${target} ${locale} description`).toBe('string');
      }
    }
  });

  it('exposes the same for the Bokmoo pack: its default and every route it declares, in the storefront languages', () => {
    expect(getDeclaredThemeSeo('bokmoo')).toEqual({ [DEFAULT_THEME_SEO_ROUTE]: bokmooDeclared.default, ...bokmooDeclared.pages });
    // Every route the pack renders has copy in every storefront language (the pack once wrote its routes
    // beside `default` instead of under `pages`, and none of them reached a page).
    const routes = Object.keys(getDeclaredThemeSeo('bokmoo') ?? {}).filter((route) => route !== DEFAULT_THEME_SEO_ROUTE);
    expect(routes.sort()).toEqual(['contact', 'download/app', 'help', 'home', 'privacy', 'products', 'terms']);
    for (const route of routes) {
      expect(Object.keys(getDeclaredThemeSeo('bokmoo')?.[route] ?? {}).sort()).toEqual(['de', 'en', 'fr', 'ja', 'ko', 'zh-Hans', 'zh-Hant']);
    }
  });

  it('answers undefined for anything that is not a theme', () => {
    expect(getDeclaredThemeSeo('not-a-theme')).toBeUndefined();
    // Inherited object keys must not leak a value.
    expect(getDeclaredThemeSeo('constructor')).toBeUndefined();
    expect(getDeclaredThemeSeo('__proto__')).toBeUndefined();
  });

  it('is the same table the registry exposes as ThemeMeta.seo', () => {
    expect(getThemeMeta('esim')?.seo).toBe(getDeclaredThemeSeo('esim'));
    expect(getThemeMeta('bokmoo')?.seo).toBe(getDeclaredThemeSeo('bokmoo'));
  });
});
