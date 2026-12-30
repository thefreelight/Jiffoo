// @vitest-environment jsdom

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Pagination } from '@/components/operations/Pagination';
import { Switch } from '@/components/ui/switch';

vi.mock('shared/src/i18n/react', async () => {
  const { translate } = await import('./helpers/operations');
  return { useT: () => translate };
});

it('keeps pending operations pagination inert and resets the page only when size changes', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const onChange = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.append(container);
  try {
    await act(async () => root.render(<Pagination page={2} size={20} total={null} busy onChange={onChange} />));
    const navigation = container.querySelector('nav')!;
    const pageSize = container.querySelector<HTMLSelectElement>('select')!;
    expect(navigation.getAttribute('aria-busy')).toBe('true');
    expect(navigation.textContent).toContain('— records');
    expect(pageSize.disabled).toBe(true);
    expect(Array.from(navigation.querySelectorAll('button')).every(button => button.disabled)).toBe(true);
    expect(onChange).not.toHaveBeenCalled();

    await act(async () => root.render(<Pagination page={2} size={20} total={140} onChange={onChange} />));
    const next = navigation.querySelector<HTMLButtonElement>('button[aria-label="Next page"]')!;
    expect(navigation.querySelector('[aria-current="page"]')?.textContent).toBe('2');
    await act(async () => next.click());
    await act(async () => {
      pageSize.value = '50';
      pageSize.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onChange.mock.calls).toEqual([[3, 20], [1, 50]]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it('keeps both disabled switch positions inert while allowing an enabled switch to toggle', async () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const enabledChange = vi.fn();
  const disabledChange = vi.fn();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.append(container);
  try {
    await act(async () => root.render(<>
      <Switch aria-label="Shipping" onCheckedChange={enabledChange} />
      <Switch aria-label="Disabled on" defaultChecked disabled onCheckedChange={disabledChange} />
      <Switch aria-label="Disabled off" disabled onCheckedChange={disabledChange} />
    </>));
    const enabled = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Shipping"]')!;
    const disabledOn = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Disabled on"]')!;
    const disabledOff = container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Disabled off"]')!;
    expect(enabled.getAttribute('aria-checked')).toBe('false');
    expect([disabledOn.disabled, disabledOff.disabled]).toEqual([true, true]);

    await act(async () => {
      disabledOn.click();
      disabledOff.click();
      enabled.click();
    });
    expect(disabledChange).not.toHaveBeenCalled();
    expect(disabledOn.getAttribute('aria-checked')).toBe('true');
    expect(disabledOff.getAttribute('aria-checked')).toBe('false');
    expect(enabled.getAttribute('aria-checked')).toBe('true');

    await act(async () => enabled.click());
    expect(enabled.getAttribute('aria-checked')).toBe('false');
    expect(enabledChange.mock.calls).toEqual([[true], [false]]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
