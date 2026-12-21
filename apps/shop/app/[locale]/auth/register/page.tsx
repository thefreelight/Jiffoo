/**
 * Register Page for Shop Application
 *
 * Handles user registration with email/password and OAuth.
 * Supports i18n through the translation function.
 */

'use client';

import React from 'react';
import { useAuthStore } from '@/store/auth';
import { useToast } from '@/hooks/use-toast';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { useSocialAuthProviders, type SocialProvider } from '@/hooks/use-social-auth-providers';
import { useShopTheme } from '@/lib/themes/provider';
import { useT } from 'shared/src/i18n/react';
import { isShopLocale } from '@/lib/locale';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';
import { CoreIdentityControls } from '@/components/core-identity-controls';

export default function RegisterPage() {
  const { theme, config, isLoading: themeLoading } = useShopTheme();
  const nav = useLocalizedNavigation();
  const { toast } = useToast();
  const { register, isLoading, error, clearError } = useAuthStore();
  const t = useT();
  const selfHosted = isSelfHostedShop();
  const socialAuth = useSocialAuthProviders(!selfHosted);

  // Helper function for translations with fallback
  const getText = (key: string, fallback: string): string => {
    return t ? t(key) : fallback;
  };

  if (themeLoading) {
    return (
      <div className="min-h-screen bg-gray-50 flex items-center justify-center">
        <div className="animate-pulse space-y-4">
          <div className="h-12 bg-gray-200 rounded w-1/4"></div>
          <div className="h-64 bg-gray-200 rounded"></div>
        </div>
      </div>
    );
  }

  if (!theme?.components?.RegisterPage) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-50">
        <div className="text-center max-w-md p-6">
          <h1 className="text-xl font-bold text-red-600">{getText('common.errors.componentUnavailable', 'Register Page Not Found')}</h1>
          <p className="mt-2 text-sm text-gray-600">{getText('common.errors.componentUnavailable', 'The register page component is not available in the current theme.')}</p>
        </div>
      </div>
    );
  }

  const handleSubmit = async (formData: any) => {
    try {
      clearError();
      if (formData.password !== formData.confirmPassword) {
        toast({
          title: getText('common.errors.validation', 'Validation Error'),
          description: getText('shop.auth.register.passwordMismatch', 'Passwords do not match'),
          variant: 'destructive',
        });
        return;
      }
      const result = await register({
        firstName: formData.firstName,
        lastName: formData.lastName,
        username: formData.username,
        email: formData.email,
        password: formData.password,
      });
      if (!result.emailVerified) {
        toast({
          title: getText('shop.auth.register.verifyTitle', 'Check your email'),
          description: getText('shop.auth.register.verifyMessage', 'Enter the six-digit code we sent to finish registration.'),
        });
        nav.push(`/auth/verify-email?email=${encodeURIComponent(formData.email)}`);
        return;
      }
      toast({
        title: getText('shop.auth.register.success', 'Registration successful'),
        description: getText('shop.auth.register.welcomeMessage', 'Welcome! You have been registered and logged in successfully.'),
      });
      nav.push('/');
    } catch (error: any) {
      const message = error?.message || getText('common.errors.tryAgain', 'Please try again');
      if (error?.code === 'EMAIL_NOT_VERIFIED' || /already registered but has not been verified/i.test(message)) {
        toast({
          title: getText('shop.auth.verifyTitle', 'Verify your email'),
          description: getText('shop.auth.verifyMessage', 'Your account is waiting for verification. Enter the code we sent, or request a new one.'),
        });
        nav.push(`/auth/verify-email?email=${encodeURIComponent(formData.email)}`);
        return;
      }
      toast({
        title: getText('shop.auth.register.failed', 'Registration failed'),
        description: message,
        variant: 'destructive',
      });
    }
  };

  const handleOAuthClick = async (provider: SocialProvider) => {
    try {
      const redirectUrl = new URL(nav.getHref('/auth/callback'), window.location.origin).toString();
      await socialAuth.start(provider, redirectUrl);
    } catch (oauthError: any) {
      toast({
        title: getText('shop.auth.register.oauthFailed', 'OAuth registration failed'),
        description: oauthError?.message || getText('common.errors.tryAgain', 'Please try again'),
        variant: 'destructive',
      });
    }
  };

  const handleNavigateToLogin = () => {
    nav.push('/auth/login');
  };

  const RegisterPageComponent = theme.components.RegisterPage;

  const registrationForm = (
    <RegisterPageComponent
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
      onSubmit={handleSubmit}
      onNavigateToLogin={handleNavigateToLogin}
      onOAuthClick={() => handleOAuthClick('google')}
      onAppleOAuthClick={() => handleOAuthClick('apple')}
      onFacebookOAuthClick={() => handleOAuthClick('facebook')}
    />
  );
  return selfHosted && isShopLocale(nav.locale)
    ? <>{registrationForm}<CoreIdentityControls locale={nav.locale} /></>
    : registrationForm;
}
