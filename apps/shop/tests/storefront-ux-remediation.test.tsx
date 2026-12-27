// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HeaderSearch } from '../components/header-search';
import { PasswordRecoveryLinks } from '../components/password-recovery-links';
import { VariantPicker } from '../components/variant-picker';
import { recoveryNavigation } from '../lib/auth-contract';
import { storefrontMessages } from '../lib/storefront-messages';

const state = vi.hoisted(() => ({ push: vi.fn(), request: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: state.push }) }));
vi.mock('next/link', () => ({ default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a> }));
vi.mock('../lib/client-availability', () => ({
  availabilityFetch: state.request,
  useShopAvailability: () => ({ blocked: false, clear: vi.fn(), capture: vi.fn() }),
}));

async function withRoot(run: (host: HTMLDivElement, render: (node: ReactNode) => Promise<void>) => Promise<void>) {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await run(host, async node => { await act(async () => root.render(node)); });
  } finally {
    await act(async () => root.unmount());
    host.remove();
    history.replaceState(null, '', '/');
    vi.clearAllMocks();
  }
}

it('retains the chosen SKU through a localized sign-in continuation without adding it', async () => {
  await withRoot(async (host, render) => {
    history.replaceState(null, '', '/en/products/fixture?campaign=baseline');
    const variants = [
      { id: 'one', name: 'Option 1', skuCode: 'SKU-1', stock: 10, salePrice: 10, attributes: null },
      { id: 'two', name: 'Option 2', skuCode: 'SKU-2', stock: 10, salePrice: 20, attributes: null },
    ];
    const props = { variants, locale: 'en' as const, currency: 'USD', labels: storefrontMessages('en').product, productId: 'p', slug: 'fixture' };
    await render(<VariantPicker {...props} loggedIn={false} />);
    await act(async () => host.querySelector<HTMLInputElement>('input[value=two]')!.click());
    expect(location.search).toBe('?campaign=baseline&variant=two');
    const add = () => [...host.querySelectorAll('button')].find(button => button.textContent === props.labels.addToCart)!;
    await act(async () => add().click());
    expect(state.push).toHaveBeenCalledWith('/en/login?next=%2Fen%2Fproducts%2Ffixture%3Fvariant%3Dtwo');
    await render(<VariantPicker key="return" {...props} loggedIn requestedVariant="two" />);
    expect(host.querySelector('code')?.textContent).toBe('SKU-2');
    expect(state.request).not.toHaveBeenCalled();
    await render(<VariantPicker key="stale" {...props} loggedIn requestedVariant="two"
      variants={[variants[0], { ...variants[1], stock: 0 }]} />);
    expect(add().disabled).toBe(true);
    expect(host.querySelector('input:checked')).toBeNull();
    expect(host.querySelector('[role=alert]')).not.toBeNull();
    expect(state.request).not.toHaveBeenCalled();
  });
});

it('preserves a safe return through password recovery and discards external, encoded, and ambiguous destinations', async () => {
  const next = '/zh-Hans/products/fixture?variant=two';
  const outgoing = new URL(recoveryNavigation('zh-Hans', next).forgotPassword, 'https://example.test');
  expect(outgoing.searchParams.get('next')).toBe(next);
  await withRoot(async (host, render) => {
    await render(<PasswordRecoveryLinks locale="zh-Hans" next={outgoing.searchParams.get('next')!} sendReset="Request a reset link" />);
    const links = [...host.querySelectorAll('a')].map(link => new URL(link.href));
    expect(links.map(link => link.pathname)).toEqual(['/zh-Hans/forgot-password', '/zh-Hans/login']);
    expect(links.map(link => link.searchParams.get('next'))).toEqual([next, next]);
  });
  for (const rejected of ['//example.test', '/%252Fexample.test', '/%5cexample.test', ['/en/cart', '/en/checkout']]) {
    expect(recoveryNavigation('en', rejected)).toEqual({ login: '/en/login', forgotPassword: '/en/forgot-password' });
  }
});

it('moves focus into mobile search and closes it with Escape, returning focus to the trigger', async () => {
  await withRoot(async (host, render) => {
    await render(<HeaderSearch locale="en" label="Search products" actionLabel="Search" />);
    const disclosure = host.querySelector('details')!;
    const trigger = disclosure.querySelector('summary')!;
    const input = disclosure.querySelector('input')!;
    await act(async () => trigger.click());
    expect(disclosure.open).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(input);
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(disclosure.open).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(trigger);
  });
});
