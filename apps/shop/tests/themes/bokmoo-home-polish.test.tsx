import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FooterProps, HeaderProps } from 'shared/src/types/theme';
import { Footer } from '@shop-themes/bokmoo/src/components/Footer';
import { Header } from '@shop-themes/bokmoo/src/components/Header';
import { HomePage } from '@shop-themes/bokmoo/src/components/HomePage';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const themeRoot = path.resolve(__dirname, '../../../../packages/shop-themes/bokmoo');
const read = (file: string) => readFileSync(path.join(themeRoot, file), 'utf8');

const noop = () => undefined;
const headerProps: HeaderProps = {
  locale: 'zh-Hans',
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
  locale: 'zh-Hans',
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

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}), text: async () => '' })));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('bokmoo homepage polish guards', () => {
  it('ships no external Google Fonts import in tokens or runtime bundle', () => {
    for (const file of ['src/tokens.css', 'theme-pack/tokens.css', 'theme-pack/runtime/theme-runtime.css', 'theme-pack/runtime/theme-runtime.js']) {
      expect(read(file), file).not.toContain('fonts.googleapis.com');
    }
  });

  it('hides the cart badge dot when the cart is empty and shows a count when non-empty', () => {
    const empty = render(<Header {...headerProps} cartItemCount={0} />);
    const emptyCartBtn = empty.getByRole('button', { name: '购物车' });
    expect(emptyCartBtn.querySelector('span')).toBeNull();
    empty.unmount();

    const filled = render(<Header {...headerProps} cartItemCount={2} />);
    const filledCartBtn = filled.getByRole('button', { name: '购物车' });
    expect(filledCartBtn.textContent).toContain('2');
  });

  it('uses Simplified Chinese wording consistently in zh-Hans chrome', () => {
    const { container } = render(
      <>
        <Header {...headerProps} locale="zh-Hans" />
        <Footer {...footerProps} locale="zh-Hans" />
      </>,
    );
    expect(container.querySelector('.bokmoo-header-signin-label')?.textContent).toBe('登录');
    expect(screen.getByRole('button', { name: '打开菜单' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '支持' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '菜单' })).toBeTruthy();
    expect(container.textContent).not.toMatch(/登入|支援|选单/);
  });

  it('closes the language menu on Escape', () => {
    render(<Header {...headerProps} locale="zh-Hans" />);
    const toggle = screen.getByRole('button', { name: '语言' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('offers hero value copy, compare CTA, direct app links, popular destinations, and product-aligned FAQs', () => {
    const { container } = render(<HomePage locale="zh-Hans" onNavigate={vi.fn()} />);
    expect(container.textContent).toContain('国行 iPhone 也能用 eSIM');
    expect(screen.getByRole('button', { name: '对比两款硬件' })).toBeTruthy();

    const appStore = screen.getByRole('link', { name: 'App Store' });
    const googlePlay = screen.getByRole('link', { name: 'Google Play' });
    const directApk = screen.getByRole('link', { name: 'Direct APK' });
    expect(appStore.getAttribute('href')).toContain('apps.apple.com');
    expect(googlePlay.getAttribute('href')).toContain('play.google.com');
    expect(directApk.getAttribute('href')).toContain('.apk');

    const chips = container.querySelectorAll('[data-purpose="popular-destinations"] a.bokmoo-dest-chip');
    expect(chips.length).toBeGreaterThanOrEqual(6);
    expect(chips[0].getAttribute('href')).toBe('https://esim.bokmoo.com/zh-Hans/search?q=Japan');

    expect(container.textContent).toContain('国行 iPhone 可以用吗？买卡包含流量套餐吗？');
    expect(container.textContent).toContain('50 秒看懂 BOKMOO');
    expect(container.textContent).toContain('选择 Bokmoo 实体卡或智能 eSIM 卡。');
  });

  it('ships identical home polish CSS in both stylesheets and keeps mobile chat launcher clear of bottom nav', () => {
    const block = /\/\* >>> Home polish[\s\S]*?\/\* <<< Home polish end \*\//;
    const srcBlock = block.exec(read('src/tokens.css'))?.[0];
    const packBlock = block.exec(read('theme-pack/tokens.css'))?.[0];
    expect(srcBlock).toBeTruthy();
    expect(packBlock).toBe(srcBlock);
    expect(read('src/tokens.css')).toContain('bottom: calc(5.5rem + env(safe-area-inset-bottom))');
    expect(read('theme-pack/tokens.css')).toContain('@media (max-width: 639px)');
  });
});
