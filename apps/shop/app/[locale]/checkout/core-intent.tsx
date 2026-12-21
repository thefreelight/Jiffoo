'use client';

import { createContext, useContext, type ReactNode } from 'react';

const CoreIntent = createContext<string | undefined>(undefined);

export function CoreCheckoutIntent({ id, children }: { id?: string; children: ReactNode }) {
  return <CoreIntent.Provider value={id}>{children}</CoreIntent.Provider>;
}

export function useCoreCheckoutIntent() {
  return useContext(CoreIntent);
}
