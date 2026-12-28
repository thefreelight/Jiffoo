import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { renderBrandPage } from '../presentation';
import { renderStorefrontPage } from '@/components/storefront-page';
import type { StorefrontPageProps } from '@/lib/storefront-page';

const form = <form aria-label="Synthetic Core form"><button type="submit">Continue</button></form>;
const title = <h1>Synthetic Core title</h1>;
const secondary = <aside aria-label="Synthetic Core summary">USD 17.25</aside>;

describe('compiled page presentation', () => {
  it('leaves the existing Default page unchanged', () => {
    const core = <main>{title}{form}</main>;
    expect(renderStorefrontPage({ kind: 'auth', mode: 'login', locale: 'en', primary: form }, core)).toBe(core);
  });

  it.each([
    { kind: 'auth', mode: 'login', locale: 'en', primary: form },
    { kind: 'account', locale: 'en', title: 'Account', navigation: <nav>Core account links</nav>, primary: form },
    { kind: 'catalog', locale: 'en', heading: title, primary: form, hasResults: true },
    { kind: 'product', locale: 'en', heading: title, primary: form, secondary },
    { kind: 'cart', locale: 'en', heading: title, primary: form, secondary },
    { kind: 'checkout', locale: 'en', title: 'Checkout', primary: form, secondary, mobileSummary: <details>Core mobile summary</details> },
    { kind: 'orders', locale: 'en', title: 'Orders', navigation: <nav>Core account links</nav>, primary: form },
    { kind: 'order', locale: 'en', heading: title, primary: form, secondary },
    { kind: 'result', locale: 'en', heading: title, primary: secondary, actions: form },
  ] satisfies StorefrontPageProps[])('places Core actions exactly once in $kind', (page) => {
    const html = renderToStaticMarkup(renderBrandPage(page));
    expect(html).toContain(`data-brand-page="${page.kind}"`);
    expect(html.match(/aria-label="Synthetic Core form"/g)).toHaveLength(1);
    expect(html.match(/<main\b/g)).toHaveLength(1);
  });
});
