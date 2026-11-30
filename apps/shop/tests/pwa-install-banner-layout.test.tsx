import type * as React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The install banner is shown through the toaster, whose viewport places it and pads it from
 * the screen's edges. Carrying `fixed` and `relative` at once, with offsets of its own, it was
 * laid out 16px past the edge of a phone screen and made the whole page scroll sideways.
 */

vi.mock('framer-motion', async () => {
  const React = await import('react');
  type MotionProps = { children?: React.ReactNode } & Record<string, unknown>;
  const handler: ProxyHandler<Record<string, unknown>> = {
    get: (_target, tag: string) => ({ children, variants: _variants, initial: _initial, animate: _animate, exit: _exit, transition: _transition, whileHover: _whileHover, ...props }: MotionProps) =>
      React.createElement(tag, props as React.HTMLAttributes<HTMLElement>, children),
  };
  const plain = new Proxy<Record<string, unknown>>({}, handler);
  return { motion: plain, AnimatePresence: ({ children }: { children?: React.ReactNode }) => children ?? null };
});
vi.mock('next/navigation', () => ({ usePathname: () => '/zh-Hans/articles/100' }));
vi.mock('@/hooks/use-pwa-install', () => ({
  usePwaInstall: () => ({ isInstallable: true, isInstalled: false, isPrompting: false, error: null, initialize: () => {}, promptInstall: async () => {}, clearError: () => {} }),
}));

import { PwaInstallBanner } from '@/components/pwa-install-banner';

const POSITION_CLASSES = ['static', 'fixed', 'absolute', 'relative', 'sticky'];

describe('the install banner’s own layout', () => {
  it('is placed by the toaster’s viewport, with no position or offsets of its own but one box for its countdown', async () => {
    render(<PwaInstallBanner />);
    const banner = await screen.findByRole('banner');
    const classes = banner.className.split(/\s+/);
    expect(classes.filter((name) => POSITION_CLASSES.includes(name))).toEqual(['relative']);
    // An offset of its own would move it past the padded viewport; the zero offsets of its position are nothing.
    for (const offset of ['left-4', 'right-4', 'inset-x-4', 'top-2', 'bottom-2', 'inset-y-4']) expect(classes, offset).not.toContain(offset);
    expect(classes).toContain('overflow-hidden');
  });
});
