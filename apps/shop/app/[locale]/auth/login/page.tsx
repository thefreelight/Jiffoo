/**
 * Login Page for Shop Application
 *
 * Handles user authentication with email/password and OAuth.
 * Supports i18n through the translation function.
 */

'use client';

import { PasskeyControls } from 'shared/api/passkeys';
import { apiClient } from '@/lib/api';

import React from 'react';
import { useRouter } from 'next/navigation';
import { useAuthStore } from '@/store/auth';
import { useToast } from '@/hooks/use-toast';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { useSocialAuthProviders, type SocialProvider } from '@/hooks/use-social-auth-providers';
import { useShopTheme } from '@/lib/themes/provider';
import { useT } from 'shared/src/i18n/react';
import { LoadingState, ErrorState } from '@/components/ui/state-components';
import { safeNextPath } from '@/lib/auth-contract';
import { isShopLocale } from '@/lib/locale';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';
import { CoreIdentityControls } from '@/components/core-identity-controls';

export default function LoginPage() {
  const { theme, config, isLoading: themeLoading } = useShopTheme();
  const router = useRouter();
  const nav = useLocalizedNavigation();
  const { toast } = useToast();
  const { login, isLoading, error, clearError } = useAuthStore();
  const t = useT();
  const selfHosted = isSelfHostedShop();
  const socialAuth = useSocialAuthProviders(!selfHosted);

  React.useEffect(() => {
    try {
      router.prefetch(`/${nav.locale}/auth/forgot-password`);
    } catch {
      // Prefetch is best-effort; navigation still works without it.
    }
  }, [router, nav.locale]);

  // Helper function for translations with fallback
  const getText = (key: string, fallback: string): string => {
    return t ? t(key) : fallback;
  };

  // Theme loading state - use unified LoadingState component
  if (themeLoading) {
    return (
      <LoadingState
        type="spinner"
        message={getText('common.actions.loading', 'Loading...')}
        fullPage
      />
    );
  }

  // If theme component is unavailable, use ErrorState fallback
  if (!theme?.components?.LoginPage) {
    const NotFoundComponent = theme?.components?.NotFound;
    if (NotFoundComponent) {
      return (
        <NotFoundComponent
          route="/auth/login"
          message={getText('common.errors.loginUnavailable', 'Login component unavailable')}
          config={config}
          onGoHome={() => nav.push('/')}
          t={t}
        />
      );
    }

    return (
      <ErrorState
        title={getText('common.errors.themeUnavailable', 'Theme Component Unavailable')}
        message={getText('common.errors.loginUnavailable', 'Unable to load login component')}
        onGoHome={() => nav.push('/')}
        fullPage
      />
    );
  }

  const handleSubmit = async (email: string, password: string, usePasskey = false) => {
    try {
      clearError();
      if (usePasskey) await login('', '', true);
      else await login(email, password);
      toast({
        title: getText('shop.auth.login.success', 'Login successful'),
        description: getText('shop.auth.login.welcomeBack', 'Welcome back!'),
      });
      const next = new URLSearchParams(window.location.search).get('next');
      const coreDestination = isSelfHostedShop() && next && isShopLocale(nav.locale) ? safeNextPath(next, nav.locale) : null;
      const redirectPath = coreDestination ?? sessionStorage.getItem('redirectAfterLogin');
      if (redirectPath) {
        // redirectPath already contains /{locale} from nav.getHref()
        // Use for redirect after login
        sessionStorage.removeItem('redirectAfterLogin');
        router.push(redirectPath);
      } else {
        // A successful sign-in should expose the user's account state directly.
        // Keep explicit checkout redirects intact, but never leave the user on
        // the anonymous landing page after authentication.
        nav.push('/profile');
      }
    } catch (error: any) {
      const message = error?.message || getText('common.errors.tryAgain', 'Please try again');
      if (error?.code === 'EMAIL_NOT_VERIFIED' || /email not verified/i.test(message)) {
        toast({
          title: getText('shop.auth.verifyTitle', 'Verify your email'),
          description: getText('shop.auth.verifyMessage', 'Enter the six-digit code we sent, or request a new one.'),
        });
        nav.push(`/auth/verify-email?email=${encodeURIComponent(email)}`);
        return;
      }
      toast({
        title: getText('shop.auth.login.failed', 'Login failed'),
        description: message,
        variant: 'destructive',
      });
    }
  };



  const handleNavigateToRegister = () => {
    nav.push('/auth/register');
  };

  const handleNavigateToForgotPassword = () => {
    nav.push('/auth/forgot-password');
  };

  const handleOAuthClick = async (provider: SocialProvider) => {
    try {
      const redirectUrl = new URL(nav.getHref('/auth/callback'), window.location.origin).toString();
      await socialAuth.start(provider, redirectUrl);
    } catch (oauthError: any) {
      toast({
        title: getText('shop.auth.login.oauthFailed', 'OAuth login failed'),
        description: oauthError?.message || getText('common.errors.tryAgain', 'Please try again'),
        variant: 'destructive',
      });
    }
  };

  const LoginPageComponent = theme.components.LoginPage;

  const passkeyControl = !selfHosted && (
    <PasskeyControls key={nav.locale} surface="shop" locale={nav.locale} client={apiClient} disabled={isLoading} onLogin={() => handleSubmit('', '', true)} />
  );
  const loginForm = (
    <LoginPageComponent
      passkeyControl={theme.inlinePasskey ? passkeyControl : undefined}
      isLoading={isLoading}
      error={error}
      config={config}
      locale={nav.locale}
      t={t}
      socialAuthStatus={{
        google: socialAuth.google,
        apple: socialAuth.apple,
        facebook: socialAuth.facebook,
        isLoading: socialAuth.isLoading,
      }}
      onSubmit={(email, password) => handleSubmit(email, password)}
      onNavigateToRegister={handleNavigateToRegister}
      onOAuthClick={() => handleOAuthClick('google')}
      onAppleOAuthClick={() => handleOAuthClick('apple')}
      onFacebookOAuthClick={() => handleOAuthClick('facebook')}
      onNavigateToForgotPassword={handleNavigateToForgotPassword}
    />
  );
  return selfHosted && isShopLocale(nav.locale)
    ? <>{loginForm}<CoreIdentityControls locale={nav.locale} /></>
    : <>{!theme.inlinePasskey && passkeyControl}{loginForm}</>;
}
