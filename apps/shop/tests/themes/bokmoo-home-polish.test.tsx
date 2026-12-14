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

  it('uses Simplified Chinese wording consistently in zh-Hans chrome and native 4-tab mobile bar', () => {
    const { container } = render(
      <>
        <Header {...headerProps} locale="zh-Hans" />
        <Footer {...footerProps} locale="zh-Hans" />
      </>,
    );
    expect(container.querySelector('.bokmoo-header-signin-label')?.textContent).toBe('登录');
    expect(screen.getByRole('button', { name: '首页' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '硬件卡' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'eSIM 套餐' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '我的' })).toBeTruthy();
    expect(container.querySelector('[data-purpose="footer-payments"]')?.textContent).toContain('支付宝');
    expect(container.querySelector('[data-purpose="footer-payments"]')?.textContent).toContain('Stripe');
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

  it('matches Stitch Obsidian Aurum layout: misty lake hero with watch-film trigger, app showcase, 4G/5G destination cards, and product-aligned FAQs', () => {
    const { container } = render(<HomePage locale="zh-Hans" onNavigate={vi.fn()} />);
    expect(container.querySelector('[data-purpose="hero-mist-backdrop"]')).toBeTruthy();
    expect(container.textContent).toContain('一张实体卡，多个 eSIM。');
    expect(container.querySelector('[data-purpose="watch-film-trigger"]')?.textContent).toContain('观看短片');

    const appStore = screen.getByRole('link', { name: 'App Store' });
    const googlePlay = screen.getByRole('link', { name: 'Google Play' });
    const directApk = screen.getByRole('link', { name: 'Direct APK' });
    expect(appStore.getAttribute('href')).toContain('apps.apple.com');
    expect(googlePlay.getAttribute('href')).toContain('play.google.com');
    expect(directApk.getAttribute('href')).toContain('.apk');
    expect(screen.getByRole('link', { name: /下载 BOKMOO App/ })).toBeTruthy();

    const chips = container.querySelectorAll('[data-purpose="popular-destinations"] a.bokmoo-dest-chip');
    expect(chips.length).toBeGreaterThanOrEqual(6);
    expect(chips[0].getAttribute('href')).toBe('https://esim.bokmoo.com/zh-Hans/search?q=Japan');
    expect(chips[0].textContent).toContain('4G / 5G');

    expect(container.textContent).toContain('我的手机是否兼容 BOKMOO？国行 iPhone 能用吗？');
    expect(container.textContent).toContain('硬件是一次买断吗？支持第三方 eSIM 二维码吗？');
    expect(container.textContent).toContain('换配置，不换卡。');
  });

  it('places hardware plinths directly after the hero with trust strip, Atelier compare table, and closing CTA', () => {
    const { container } = render(<HomePage locale="zh-Hans" onNavigate={vi.fn()} />);

    const hardware = container.querySelector<HTMLElement>('#hardware');
    expect(hardware).toBeTruthy();
    expect(hardware?.previousElementSibling?.querySelector('[data-purpose="hero-card"]')).toBeTruthy();

    const proof = container.querySelector('[data-purpose="hero-proof"]')?.textContent ?? '';
    expect(proof).toContain('支付宝');
    expect(proof).toContain('Stripe');

    const trust = container.querySelector('[data-purpose="hardware-trust"]')?.textContent ?? '';
    expect(trust).toContain('支付宝');
    expect(trust).toContain('微信支付');
    expect(trust).toContain('Apple Pay');
    expect(trust).toContain('Stripe');
    expect(trust).toContain('大陆 3 天内送达，海外 7–15 天');

    const closing = container.querySelector('[data-purpose="closing-cta"]');
    expect(closing?.textContent).toContain('一张卡，开启无界连接。');
    expect(closing?.textContent).toContain('立即选卡');
  });

  it('explicitly resets .bokmoo-film-heading visibility in both stylesheets', () => {
    for (const file of ['src/tokens.css', 'theme-pack/tokens.css']) {
      const css = read(file);
      expect(css, file).toMatch(/\.bokmoo-film-heading \{[^}]*position: static;[^}]*clip-path: none;/);
    }
  });

  it('uses unified Obsidian Aurum dark styling without light bands or redundant legacy sections', () => {
    const { container } = render(<HomePage locale="zh-Hans" onNavigate={vi.fn()} />);
    expect(container.querySelectorAll('section[data-surface="light"]')).toHaveLength(0);
    expect(container.querySelector('[data-purpose="features-summary"]')).toBeNull();
    expect(container.querySelector('[data-purpose="three-steps"]')).toBeNull();
    for (const file of ['src/tokens.css', 'theme-pack/tokens.css']) {
      const css = read(file);
      expect(css, file).not.toContain('background: #f5f2eb;');
      expect(css, file).toContain('.bokmoo-hero-stage');
      expect(css, file).toContain('.bokmoo-plinth-stand');
    }
  });

  it('emits expanding golden water ripples when hovering or touching the hero card', () => {
    const { container } = render(<HomePage locale="zh-Hans" onNavigate={vi.fn()} />);
    const heroCard = container.querySelector<HTMLElement>('[data-purpose="hero-card"]');
    expect(heroCard).toBeTruthy();
    expect(container.querySelectorAll('[data-purpose="hero-water-ripple"]')).toHaveLength(0);

    fireEvent.pointerEnter(heroCard!);
    const waves = container.querySelectorAll('[data-purpose="hero-water-ripple"]');
    expect(waves).toHaveLength(1);
    expect(waves[0].querySelectorAll('.bokmoo-hero-ripple-ring')).toHaveLength(3);

    const outerRing = waves[0].querySelector('.bokmoo-hero-ripple-ring-3')!;
    fireEvent.animationEnd(outerRing);
    expect(container.querySelectorAll('[data-purpose="hero-water-ripple"]')).toHaveLength(0);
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
