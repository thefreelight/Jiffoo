import type { JSX, ReactNode } from 'react';
import type { ShopLocale } from './locale';

export type StorefrontPageProps =
  | { kind: 'auth'; locale: ShopLocale; mode: 'login' | 'register' | 'forgot-password' | 'reset-password' | 'verify-email' | 'identity-finish'; primary: ReactNode }
  | { kind: 'account'; locale: ShopLocale; title: string; navigation: ReactNode; primary: ReactNode }
  | { kind: 'orders'; locale: ShopLocale; title: string; navigation: ReactNode; primary: ReactNode; filters?: ReactNode }
  | { kind: 'catalog'; locale: ShopLocale; heading: ReactNode; navigation?: ReactNode; controls?: ReactNode; primary: ReactNode; hasResults: boolean }
  | { kind: 'product'; locale: ShopLocale; slug: string; heading: ReactNode; primary: ReactNode; secondary: ReactNode; footer?: ReactNode }
  | { kind: 'order'; locale: ShopLocale; heading: ReactNode; primary: ReactNode; secondary: ReactNode; footer?: ReactNode }
  | { kind: 'cart'; locale: ShopLocale; heading?: ReactNode; primary: ReactNode; secondary?: ReactNode }
  | { kind: 'checkout'; locale: ShopLocale; title: string; primary: ReactNode; secondary: ReactNode; mobileSummary: ReactNode }
  | { kind: 'result'; locale: ShopLocale; heading: ReactNode; primary: ReactNode; actions: ReactNode };

export type StorefrontPageRenderer = (page: StorefrontPageProps) => JSX.Element | null;
