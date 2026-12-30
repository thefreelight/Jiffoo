// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { renderBrandPage } from '../brands/bokmoo/presentation';

it('mounts the brand presentation without server dependencies, and uses only the current same-origin facts', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const request = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const first = 'bokmoo-qa-apac-10gb-30d';
  const second = 'bokmoo-qa-jp-1gb-7d';
  const unavailable = 'bokmoo-qa-unverified';
  let respondToFirst!: (response: Response) => void;

  function payload(gb: number, validityDays: number, destinations: string[]) {
    return Response.json({ success: true, data: { gb, validityDays, destinations } });
  }

  async function render(slug: string) {
    await act(async () => root.render(renderBrandPage({
      kind: 'product', slug, locale: 'en', heading: <h1>Core plan</h1>,
      primary: <button type="button">Core purchase</button>, secondary: null,
    })));
  }

  try {
    request.mockImplementationOnce(() => new Promise(resolve => { respondToFirst = resolve; }))
      .mockResolvedValueOnce(payload(1, 7, ['JP']))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    await render(first);
    expect(request.mock.calls[0]?.[0]).toBe(`/bff/bokmoo/plans/${first}?locale=en`);
    const firstSignal = request.mock.calls[0]?.[1]?.signal;
    expect(firstSignal?.aborted).toBe(false);
    await render(second);
    expect(firstSignal?.aborted).toBe(true);
    expect(container.textContent).toContain('1 GB');
    expect(container.textContent).toContain('7 days');
    expect(container.textContent).toContain('Japan');
    await act(async () => respondToFirst(payload(10, 30, ['JP', 'SG'])));
    expect(container.textContent).not.toContain('10 GB');
    await render(unavailable);
    expect(container.textContent).not.toContain('1 GB');
    expect(container.textContent).toContain('Core purchase');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
