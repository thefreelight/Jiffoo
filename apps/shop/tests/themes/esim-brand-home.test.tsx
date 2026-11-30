/**
 * @vitest-environment-options {"url": "https://esim.bokmoo.com/zh-Hans/products"}
 */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { HeaderProps } from 'shared/src/types/theme';
import { Header } from '@shop-themes/esim/src/components/Header';
import { officialHomeHref } from '@shop-themes/esim/src/lib/brand-home';

// The eSIM mall's logo (2026-11-30, esim 0.0.32). It asked for the mall's own home — the page the visitor is
// already on — so clicking it did nothing. On the mall (esim.bokmoo.com) it is now the way back to the brand's
// home page, in the visitor's language; anywhere else the mall is shown, it is what it was.

const noop = () => undefined;
const props = (overrides: Partial<HeaderProps> = {}): HeaderProps => ({
  locale: 'zh-Hans',
  isAuthenticated: false,
  cartItemCount: 0,
  onNavigate: noop,
  onLogout: noop,
  onNavigateToCart: noop,
  onNavigateToProfile: noop,
  onNavigateToLogin: noop,
  onNavigateToRegister: noop,
  onNavigateToHome: noop,
  onNavigateToProducts: noop,
  onNavigateToCategories: noop,
  onNavigateToDeals: noop,
  onSearch: noop,
  ...overrides,
});

/** Clicks like a visitor would and reports whether the page's own code asked the browser to let the link through. */
const clickLeavingToTheBrowser = (element: Element): boolean => {
  const seen: boolean[] = [];
  const watch = (event: Event) => {
    seen.push(event.defaultPrevented);
    event.preventDefault(); // jsdom has no navigation; what matters is what the page's code decided before this
  };
  document.addEventListener('click', watch);
  fireEvent.click(element);
  document.removeEventListener('click', watch);
  return seen[0] === false;
};

describe('the eSIM mall’s logo on the mall', () => {
  it('is a link to the brand’s home page, in the visitor’s language', () => {
    render(<Header {...props()} />);
    const logo = screen.getByRole('link', { name: 'BOKMOO' });
    expect(logo.getAttribute('data-purpose')).toBe('brand-logo');
    expect(logo.getAttribute('href')).toBe('https://bokmoo.com/zh-Hans');
  });

  it('follows the storefront’s language', () => {
    const { rerender } = render(<Header {...props()} />);
    rerender(<Header {...props({ locale: 'ja' })} />);
    expect(screen.getByRole('link', { name: 'BOKMOO' }).getAttribute('href')).toBe('https://bokmoo.com/ja');
    rerender(<Header {...props({ locale: 'en' })} />);
    expect(screen.getByRole('link', { name: 'BOKMOO' }).getAttribute('href')).toBe('https://bokmoo.com/en');
  });

  it('leaves the click to the browser, so it changes page in the same tab and still opens in a new tab on a modified click', () => {
    const home = vi.fn();
    render(<Header {...props({ onNavigateToHome: home })} />);
    expect(clickLeavingToTheBrowser(screen.getByRole('link', { name: 'BOKMOO' }))).toBe(true);
    expect(home, 'no detour through the mall’s own home').not.toHaveBeenCalled();
  });
});

describe('the eSIM mall’s logo anywhere else', () => {
  const hostedOn = (hostname: string) => vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, hostname } as never);

  it('is the mall’s own home: where it was shown under another host, a preview for instance', () => {
    const elsewhere = hostedOn('preview.example.com');
    try {
      const home = vi.fn();
      render(<Header {...props({ locale: 'en', onNavigateToHome: home })} />);
      const logo = screen.getByRole('link', { name: 'BOKMOO' });
      expect(logo.getAttribute('href')).toBe('#read');
      expect(clickLeavingToTheBrowser(logo)).toBe(false);
      expect(home).toHaveBeenCalledTimes(1);
    } finally {
      elsewhere.mockRestore();
    }
  });

  it('knows the brand’s domain from anything else', () => {
    expect(officialHomeHref('esim.bokmoo.com', 'fr')).toBe('https://bokmoo.com/fr');
    expect(officialHomeHref('bokmoo.com', 'en'), 'the brand’s site itself is not a subdomain').toBeNull();
    expect(officialHomeHref('esim.bokmoo.com.evil.example', 'en'), 'the brand’s domain only at the end').toBeNull();
    expect(officialHomeHref('localhost', 'en')).toBeNull();
    expect(officialHomeHref('127.0.0.1', 'en')).toBeNull();
    expect(officialHomeHref('esim.bokmoo.com', ''), 'no language given').toBe('https://bokmoo.com/en');
  });
});
