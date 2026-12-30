// @vitest-environment jsdom
import { act } from 'react';
import { hydrateRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PlanResults } from '../brands/bokmoo/components/PlanResults';

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('destination=HKMO'),
}));

it('hydrates a stable placeholder before resolving country names and filtering plans in the browser', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const page = <PlanResults locale="en" currency="USD" plans={[
    {
      id: 'hkmo', name: 'Synthetic HKMO plan', slug: 'bokmoo-qa-hkmo-3gb-15d', price: 5.5,
      facts: { destinations: ['HK', 'MO'], gb: 3, validityDays: 15, region: 'HKMO' },
    },
    {
      id: 'japan', name: 'Synthetic Japan plan', slug: 'bokmoo-qa-jp-1gb-7d', price: 2,
      facts: { destinations: ['JP'], gb: 1, validityDays: 7 },
    },
  ]} />;
  const onRecoverableError = vi.fn();
  let root: Root | undefined;
  try {
    container.innerHTML = renderToString(page);
    expect(container.textContent).toContain('Loading plans');
    expect(container.querySelector('[data-catalog-results]')).toBeNull();
    expect(container.textContent).not.toContain('Hong Kong');
    await act(async () => { root = hydrateRoot(container, page, { onRecoverableError }); });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Synthetic HKMO plan');
    expect(container.textContent).not.toContain('Synthetic Japan plan');
    expect(container.textContent).toContain('3 GB');
    expect(container.textContent).toContain('15 days');
    expect(container.textContent).toContain('Hong Kong');
    expect(container.textContent).toContain('$5.50');
    expect(container.querySelector('a[href="/en/products/bokmoo-qa-hkmo-3gb-15d"]')).not.toBeNull();
  } finally {
    if (root) await act(async () => root?.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
