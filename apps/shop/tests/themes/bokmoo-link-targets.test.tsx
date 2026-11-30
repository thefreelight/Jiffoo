import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FooterProps, HeaderProps } from 'shared/src/types/theme';
import { Footer } from '@shop-themes/bokmoo/src/components/Footer';
import { Header } from '@shop-themes/bokmoo/src/components/Header';
import { getDeclaredThemeOrganization, getDeclaredThemeSeo } from '@/lib/themes/theme-seo';

const themeRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../packages/shop-themes/bokmoo');
const STOREFRONT_LOCALES = ['en', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'fr', 'de'];

// Every navigation link carries the real address of its page, in the page's
// language. They used to be `href="#"` with a click handler, which works for a
// visitor and goes nowhere for a crawler: no page linked to the catalog, the
// help center, the terms or the privacy policy, so none of them could be found
// through the site.

const noop = () => undefined;
const headerProps: HeaderProps = {
  locale: 'en',
  isAuthenticated: false,
  cartItemCount: 0,
  onSearch: noop,
  onLogout: noop,
  onNavigateToCart: noop,
  onNavigateToProfile: noop,
  onNavigateToLogin: noop,
  onNavigateToRegister: noop,
  onNavigateToHome: noop,
  onNavigateToProducts: noop,
  onNavigateToCategories: noop,
  onNavigateToDeals: noop,
};
const footerProps: FooterProps = {
  locale: 'en',
  onNavigateToProducts: noop,
  onNavigateToCategories: noop,
  onNavigateToDeals: noop,
  onNavigateToNewArrivals: noop,
  onNavigateToBestsellers: noop,
  onNavigateToHelp: noop,
  onNavigateToContact: noop,
  onNavigateToPrivacy: noop,
  onNavigateToTerms: noop,
};

const linksOf = (container: HTMLElement) =>
  [...container.querySelectorAll('a[href]')].map((anchor) => `${anchor.textContent?.trim()} -> ${anchor.getAttribute('href')}`);

// The footer mounts the support chat widget, which loads its config on mount.
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => '' })));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('bokmoo footer', () => {
  it('links to the catalog, help, contact, terms and privacy in the page language', () => {
    const { container } = render(<Footer {...footerProps} />);
    const links = linksOf(container.querySelector('.bokmoo-footer-nav') as HTMLElement);
    expect(links).toEqual([
      'Products -> /en/products',
      'Support -> /en/help',
      'Contact -> /en/contact',
      'Terms -> /en/terms',
      'Privacy -> /en/privacy',
    ]);
  });

  it('builds the same links for another language', () => {
    const { container } = render(<Footer {...footerProps} locale="ja" />);
    const links = linksOf(container.querySelector('.bokmoo-footer-nav') as HTMLElement);
    expect(links.map((link) => link.split(' -> ')[1])).toEqual(['/ja/products', '/ja/help', '/ja/contact', '/ja/terms', '/ja/privacy']);
    expect(links[0]).toMatch(/^製品 -> /);
  });

  it('leaves the address to the browser when the host provides no click handler', () => {
    // A host that provides no click handler for one link: the browser follows the address itself.
    const withoutHandler: Partial<FooterProps> = { ...footerProps };
    delete withoutHandler.onNavigateToTerms;
    const { container } = render(<Footer {...(withoutHandler as FooterProps)} />);
    const terms = [...container.querySelectorAll('.bokmoo-footer-nav a')].find((anchor) => anchor.textContent?.trim() === 'Terms') as HTMLAnchorElement;
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    terms.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });
});

describe('bokmoo header', () => {
  it('gives the brand mark, the navigation, the sign-in link and the call to action real addresses', () => {
    const { container } = render(<Header {...headerProps} />);
    const hrefOf = (selector: string) => container.querySelector(selector)?.getAttribute('href');
    expect(hrefOf('[data-purpose="brand-logo"]')).toBe('/en');
    // The call to action leads to the home page's hardware section, from any page.
    expect(hrefOf('.bokmoo-header-cta')).toBe('/en#hardware');
    expect(hrefOf('.bokmoo-header-signin')).toBe('/en/auth/login');
    expect(linksOf(container.querySelector('.bokmoo-header-nav') as HTMLElement)).toEqual([
      'Products -> /en/products',
      'eSIM -> https://esim.bokmoo.com',
      'Download App -> /en/download/app',
      'Support -> /en/help',
      'Affiliate Program -> /en/affiliate',
    ]);
  });

  it('has no link left that goes nowhere', () => {
    const { container } = render(<Header {...headerProps} locale="ko" />);
    const placeholders = [...container.querySelectorAll('a[href="#"], a[href^="#"]')].map((anchor) => anchor.textContent?.trim() || anchor.className);
    expect(placeholders).toEqual([]);
  });
});

// The copy is asserted through the storefront's own reader (getDeclaredThemeSeo), never by reading the
// manifest directly: the pack once wrote its routes beside `default` instead of under `pages`, the reader
// found none of them, and a test that read the manifest the same wrong way stayed green while every page
// fell back to the default.
describe('bokmoo page copy', () => {
  const seo = getDeclaredThemeSeo('bokmoo');
  const ROUTES = ['default', 'home', 'products', 'contact', 'help', 'privacy', 'terms', 'download/app'];

  it('reaches the storefront for each route it renders, in every storefront language', () => {
    expect(Object.keys(seo ?? {}).sort()).toEqual([...ROUTES].sort());
    for (const route of ROUTES) {
      for (const locale of STOREFRONT_LOCALES) {
        const copy = seo?.[route]?.[locale];
        expect(typeof copy?.title, `${route} ${locale} title`).toBe('string');
        expect(copy?.title, `${route} ${locale} title`).toBeTruthy();
        expect(typeof copy?.description, `${route} ${locale} description`).toBe('string');
        expect(copy?.description, `${route} ${locale} description`).toBeTruthy();
      }
    }
  });

  it('writes each language in its own words, with the brand once in a title', () => {
    for (const route of ['home', 'products']) {
      const titles = STOREFRONT_LOCALES.map((locale) => seo?.[route]?.[locale]?.title ?? '');
      expect(new Set(titles).size, route).toBe(STOREFRONT_LOCALES.length);
      for (const title of titles) expect(title.match(/BOKMOO/g)?.length ?? 0, title).toBeLessThanOrEqual(1);
    }
  });

  it('does not announce pricing or how-it-works, which it has no page for', () => {
    expect(seo?.pricing).toBeUndefined();
    expect(seo?.['how-it-works']).toBeUndefined();
  });

  it('names its logo and support address for the home page structured data', () => {
    expect(getDeclaredThemeOrganization('bokmoo')).toEqual({ logo: '/bokmoo-icon-512x512.png', email: 'support@bokmoo.com' });
  });

  it('ships a runtime with no link left that goes nowhere', () => {
    const runtime = readFileSync(path.join(themeRoot, 'theme-pack/runtime/theme-runtime.js'), 'utf8');
    for (const placeholder of ['href="#"', '"#login"', '"#ios"', '"#android"', '"#download-apk"', '"#read"', 'https://bokmoo.com/products', 'document.title=']) {
      expect(runtime.includes(placeholder), placeholder).toBe(false);
    }
  });
});
