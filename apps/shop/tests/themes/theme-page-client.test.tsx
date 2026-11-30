import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ theme: null as unknown, isLoading: false, push: vi.fn() }));

vi.mock('@/lib/themes/provider', () => ({ useShopTheme: () => ({ theme: mocks.theme, config: { brand: { name: '素心' } }, isLoading: mocks.isLoading, error: null }) }));
vi.mock('@/hooks/use-localized-navigation', () => ({ useLocalizedNavigation: () => ({ push: mocks.push, locale: 'zh-Hans' }) }));
vi.mock('shared/src/i18n/react', () => ({ useT: () => (key: string) => key }));

import ThemePageClient from '@/app/[locale]/[...segments]/ThemePageClient';

function packageWith(components: Record<string, React.ComponentType<any>>) {
  return { components: { NotFound: ({ message }: { message?: string }) => <p>not found: {message}</p>, ...components } };
}

describe('a page the theme declares for itself', () => {
  it('renders the component the manifest names, handing it the path segments and the router', () => {
    const seen: unknown[] = [];
    const EssayPage = (props: unknown) => {
      seen.push(props);
      return <h1>an essay</h1>;
    };
    mocks.theme = packageWith({ EssayPage });
    mocks.isLoading = false;

    const { container } = render(<ThemePageClient component="EssayPage" params={{ slug: 'a-b' }} />);
    expect(container.textContent).toBe('an essay');
    expect(seen[0]).toMatchObject({ params: { slug: 'a-b' }, locale: 'zh-Hans', config: { brand: { name: '素心' } } });
    expect(typeof (seen[0] as { onNavigate: unknown }).onNavigate).toBe('function');
  });

  it('shows the theme’s own not-found page when its runtime has no such component', () => {
    mocks.theme = packageWith({});
    mocks.isLoading = false;
    render(<ThemePageClient component="MissingPage" params={{}} />);
    expect(screen.getByText('not found: This theme has no page "MissingPage"')).toBeTruthy();
  });

  it('renders nothing while the theme runtime is still loading', () => {
    mocks.theme = null;
    mocks.isLoading = true;
    const { container } = render(<ThemePageClient component="EssayPage" params={{}} />);
    expect(container.innerHTML).toBe('');
  });
});
