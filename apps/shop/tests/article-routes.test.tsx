import type { ComponentType } from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * `/articles` and `/articles/[id]` belong to the active theme: the host renders
 * the theme's own ArticlesPage and ArticleDetailPage and passes only the route.
 * A theme without them gets its not-found page, as `/games` does.
 */

type Slot = ComponentType<Record<string, unknown>>;
const push = vi.fn();
const state = vi.hoisted(() => ({ theme: undefined as { components: Record<string, Slot> } | undefined }));

vi.mock('@/hooks/use-localized-navigation', () => ({
  useLocalizedNavigation: () => ({ push: (...args: unknown[]) => push(...args), locale: 'zh-Hans' }),
}));
vi.mock('@/lib/themes/provider', () => ({
  useShopTheme: () => ({ theme: state.theme, config: { brand: { name: 'Reader' } }, isLoading: false }),
}));
vi.mock('shared/src/i18n/react', () => ({ useT: () => (key: string) => key }));

import ArticlesPageClient from '@/app/[locale]/articles/ArticlesPageClient';
import ArticleDetailClient from '@/app/[locale]/articles/ArticleDetailClient';

const seen: Record<string, unknown>[] = [];
function themeWith(pages: Record<string, Slot>) {
  return { components: { NotFound: (props: Record<string, unknown>) => <p>not found: {String(props.message)}</p>, ...pages } };
}
const ArticlesPage: Slot = (props) => {
  seen.push(props);
  return <h1>theme articles page</h1>;
};
const ArticleDetailPage: Slot = (props) => {
  seen.push(props);
  return <article>theme article page</article>;
};

describe('article routes', () => {
  it('render the theme’s ArticlesPage with config, locale and the router', () => {
    state.theme = themeWith({ ArticlesPage });
    const { container } = render(<ArticlesPageClient />);
    expect(container.textContent).toContain('theme articles page');
    expect(seen.at(-1)).toMatchObject({ locale: 'zh-Hans', config: { brand: { name: 'Reader' } } });
    (seen.at(-1)?.onNavigate as (path: string) => void)('/articles?cat=seo');
    expect(push).toHaveBeenCalledWith('/articles?cat=seo');
  });

  it('render the theme’s ArticleDetailPage for the id in the URL', () => {
    state.theme = themeWith({ ArticleDetailPage });
    const { container } = render(<ArticleDetailClient articleId="532" />);
    expect(container.textContent).toContain('theme article page');
    expect(seen.at(-1)).toMatchObject({ articleId: '532', locale: 'zh-Hans' });
  });

  it('answer with the theme’s not-found page when it has no article pages', () => {
    state.theme = themeWith({});
    expect(render(<ArticlesPageClient />).container.textContent).toContain('not found: This theme has no articles page');
    expect(render(<ArticleDetailClient articleId="532" />).container.textContent).toContain('not found: This theme has no article page');
  });

  it('render nothing when the theme has neither article pages nor a not-found page', () => {
    state.theme = { components: {} } as never;
    expect(render(<ArticlesPageClient />).container.textContent).toBe('');
    expect(render(<ArticleDetailClient articleId="532" />).container.textContent).toBe('');
  });
});
