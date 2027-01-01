import React from 'react';
import { Apple, Facebook } from 'lucide-react';
import type { SocialAuthStatus } from 'shared/src/types/theme';

export type BokmooSocialProvider = 'google' | 'apple' | 'facebook';

const PROVIDERS: BokmooSocialProvider[] = ['google', 'apple', 'facebook'];

/**
 * Social sign-in entries this instance can actually serve. The host reports
 * which providers are configured through `socialAuthStatus`; an entry renders
 * only when it is both reported ready and wired to a handler. Nothing renders
 * while the probe is in flight, so a button never shows up only to answer
 * "login is not configured".
 */
export function readySocialProviders(
  status: SocialAuthStatus | undefined,
  handlers: Partial<Record<BokmooSocialProvider, unknown>>,
): BokmooSocialProvider[] {
  if (status?.isLoading) return [];
  return PROVIDERS.filter((provider) =>
    Boolean(handlers[provider]) && (status ? status[provider] === true : true),
  );
}

const BUTTON_CLASS =
  'inline-flex min-h-12 items-center justify-center gap-2 rounded-[0.95rem] border border-[var(--bokmoo-line)] bg-[color:color-mix(in_oklab,var(--bokmoo-bg)_86%,black)] px-4 text-sm font-semibold text-[var(--bokmoo-ink)] transition-colors hover:border-[var(--bokmoo-gold)] hover:text-[var(--bokmoo-gold)] disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--bokmoo-gold)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bokmoo-bg)]';

// The storefront CSS is compiled from source scans, so the column class has
// to stay a literal — a class assembled at runtime would not exist.
const GRID_COLUMNS: Record<number, string> = { 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-3' };

interface SocialAuthButtonsProps {
  providers: BokmooSocialProvider[];
  isLoading: boolean;
  onGoogle: () => void;
  onApple?: () => void;
  onFacebook?: () => void;
  className?: string;
}

export function SocialAuthButtons({
  providers,
  isLoading,
  onGoogle,
  onApple,
  onFacebook,
  className = '',
}: SocialAuthButtonsProps) {
  if (providers.length === 0) return null;

  return (
    <div className={`grid gap-3 ${GRID_COLUMNS[providers.length] ?? ''} ${className}`}>
      {providers.includes('google') ? (
        <button type="button" onClick={onGoogle} className={BUTTON_CLASS} disabled={isLoading}>
          <svg width="19" height="19" aria-hidden="true" viewBox="0 0 24 24">
              <path
                fill="#4285F4"
                d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
              />
              <path
                fill="#34A853"
                d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
              />
              <path
                fill="#FBBC05"
                d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
              />
              <path
                fill="#EA4335"
                d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
              />
            </svg>
          Google
        </button>
      ) : null}
      {providers.includes('apple') && onApple ? (
        <button type="button" onClick={onApple} className={BUTTON_CLASS} disabled={isLoading}>
          <Apple className="h-4 w-4" />
          Apple
        </button>
      ) : null}
      {providers.includes('facebook') && onFacebook ? (
        <button type="button" onClick={onFacebook} className={BUTTON_CLASS} disabled={isLoading}>
          <Facebook className="h-4 w-4" />
          Facebook
        </button>
      ) : null}
    </div>
  );
}
