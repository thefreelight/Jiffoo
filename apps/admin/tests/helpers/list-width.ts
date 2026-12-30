import { act } from 'react';
import { vi } from 'vitest';

export function measureListWidth(initialWidth: number) {
  let width = initialWidth;
  const callbacks = new Map<Element, (width: number) => void>();
  const ExistingObserver = globalThis.ResizeObserver;
  vi.stubGlobal('ResizeObserver', class extends ExistingObserver {
    private target?: Element;

    constructor(private readonly onResize: ResizeObserverCallback) {
      super(onResize);
    }

    observe(target: Element, options?: ResizeObserverOptions) {
      if (target.getAttribute('data-slot') !== 'admin-list-page') {
        super.observe(target, options);
        return;
      }
      this.target = target;
      const notify = (size: number) => this.onResize([{ target, contentRect: new DOMRect(0, 0, size, 400) } as ResizeObserverEntry], this);
      callbacks.set(target, notify);
      notify(width);
    }

    disconnect() {
      if (this.target) callbacks.delete(this.target);
      super.disconnect();
    }
  });
  return async (nextWidth: number) => {
    width = nextWidth;
    await act(async () => { for (const notify of callbacks.values()) notify(width); });
  };
}
