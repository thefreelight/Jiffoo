'use client';

import { createContext, type ReactNode } from 'react';
import type { CoreThemeLayout } from '@/lib/core-theme-layout';

export type CoreThemeShell = {
  header: CoreThemeLayout['header'];
  announcement?: ReactNode;
  footer?: ReactNode;
};

export const CoreThemeShellContext = createContext<CoreThemeShell | null>(null);

export function CoreThemeShellProvider({ value, children }: {
  value: CoreThemeShell | null;
  children: ReactNode;
}) {
  return <CoreThemeShellContext.Provider value={value}>{children}</CoreThemeShellContext.Provider>;
}
