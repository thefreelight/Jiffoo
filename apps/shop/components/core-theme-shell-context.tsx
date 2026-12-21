'use client';

import { createContext, type ReactNode } from 'react';

export const CoreThemeShellContext = createContext<{ announcement?: ReactNode; footer?: ReactNode } | null>(null);

export function CoreThemeShellProvider({ value, children }: {
  value: { announcement?: ReactNode; footer?: ReactNode } | null;
  children: ReactNode;
}) {
  return <CoreThemeShellContext.Provider value={value}>{children}</CoreThemeShellContext.Provider>;
}
