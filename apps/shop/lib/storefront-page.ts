import type { JSX, ReactNode } from 'react';
import type { ShopLocale } from './locale';

export type StorefrontPageProps =
  | { kind: 'auth'; locale: ShopLocale; mode: 'login' | 'register' | 'forgot-password' | 'reset-password' | 'verify-email' | 'identity-finish'; primary: ReactNode }
  | { kind: 'account' | 'orders'; locale: ShopLocale; title: string; navigation: ReactNode; primary: ReactNode }
  | { kind: 'catalog'; locale: ShopLocale; heading: ReactNode; controls?: ReactNode; primary: ReactNode; hasResults: boolean }
  | { kind: 'product' | 'order'; locale: ShopLocale; heading: ReactNode; primary: ReactNode; secondary: ReactNode; footer?: ReactNode }
  | { kind: 'cart'; locale: ShopLocale; heading?: ReactNode; primary: ReactNode; secondary?: ReactNode }
  | { kind: 'checkout'; locale: ShopLocale; title: string; primary: ReactNode; secondary: ReactNode; mobileSummary: ReactNode }
  | { kind: 'result'; locale: ShopLocale; heading: ReactNode; primary: ReactNode; actions: ReactNode };

export type StorefrontPageRenderer = (page: StorefrontPageProps) => JSX.Element | null;
