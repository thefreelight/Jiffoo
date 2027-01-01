/**
 * Admin Login Page
 *
 * Tenant admin authentication page with i18n support.
 */

'use client';

import { PasskeyControls } from 'shared/api/passkeys';
import { apiClient } from '@/lib/api'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { useAuthStore } from '@/lib/store'
import { useManagedPackageBranding } from '@/lib/hooks/use-api'
import { authApi } from '@/lib/api'
import { UserRound, Lock, Eye, EyeOff, Loader2 } from 'lucide-react'
import { JiffooMark } from '@/components/branding/jiffoo-mark'
import { useT, useLocale } from 'shared/src/i18n/react'
import { resolveApiErrorMessage } from '@/lib/error-utils'
import type { AuthBootstrapStatus } from 'shared/src/types/auth'
import { ZodError } from 'zod'
import { AdminLanguageSwitcher } from '@/components/i18n/admin-language-switcher'
// Validation using shared Zod schema
import { loginSchema } from 'shared'

export default function AdminLoginPage() {
  const router = useRouter()
  const { login, isAuthenticated, isLoading, checkAuth } = useAuthStore()
  const t = useT()
  const locale = useLocale()
  const brandingQuery = useManagedPackageBranding()
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [bootstrapStatus, setBootstrapStatus] = useState<AuthBootstrapStatus | null>(null)
  const [isLoadingBootstrap, setIsLoadingBootstrap] = useState(true)

  // Helper function for translations with fallback
  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback
    const translated = t(key)
    return translated === key ? fallback : translated
  }

  useEffect(() => {
    checkAuth()
  }, [checkAuth])

  useEffect(() => {
    let cancelled = false

    async function redirectFreshInstall() {
      try {
        const configuredApiBaseUrl = (process.env.NEXT_PUBLIC_API_URL || '/api').replace(/\/$/, '')
        const apiBaseUrl = configuredApiBaseUrl === '/api' || configuredApiBaseUrl.endsWith('/api')
          ? `${configuredApiBaseUrl}/v1`
          : configuredApiBaseUrl
        const response = await fetch(`${apiBaseUrl}/install/status`, { credentials: 'include' })
        if (!response.ok) return

        const status = await response.json()
        if (!cancelled && status?.isInstalled === false) {
          router.replace(`/${locale}/install`)
        }
      } catch {
        // Login remains available if the installation status endpoint is unreachable.
      }
    }

    redirectFreshInstall()

    return () => {
      cancelled = true
    }
  }, [locale, router])

  useEffect(() => {
    const branding = brandingQuery.data
    const withBrand = (brand: string, fallback: string) => {
      const translated = t ? t('merchant.auth.documentTitle', { brand }) : fallback
      return translated === 'merchant.auth.documentTitle' ? fallback : translated
    }
    document.title = branding?.mode === 'managed' && branding.displayBrandName
      ? withBrand(branding.displayBrandName, `${branding.displayBrandName} Admin`)
      : withBrand('Jiffoo', 'Jiffoo Admin')
  }, [brandingQuery.data, t])

  useEffect(() => {
    let mounted = true

    async function loadBootstrapStatus() {
      try {
        const response = await authApi.bootstrapStatus()
        if (!mounted) return
        if (response.success && response.data) {
          setBootstrapStatus(response.data)
        } else {
          setBootstrapStatus(null)
        }
      } catch {
        if (mounted) {
          setBootstrapStatus(null)
        }
      } finally {
        if (mounted) {
          setIsLoadingBootstrap(false)
        }
      }
    }

    loadBootstrapStatus()
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (isAuthenticated) {
      if (useAuthStore.getState().user?.requiresPasswordRotation) {
        router.push(`/${locale}/profile`)
        return
      }
      // Check if there's a saved redirect path
      const redirectPath = sessionStorage.getItem('redirectPath')
      if (redirectPath && redirectPath !== `/${locale}/auth/login`) {
        sessionStorage.removeItem('redirectPath')
        router.push(redirectPath)
      } else {
        router.push(`/${locale}/dashboard`)
      }
    }
  }, [isAuthenticated, router, locale])

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault()
    setError('')

    // Validation using shared Zod schema
    try {
      if (e) loginSchema.parse({ identifier, password });
      // Validation passed, proceed with login
      if (e) await login(identifier, password)
      else await login('', '', true)
      // Redirect logic after successful login is handled in useEffect
    } catch (error: unknown) {
      if (error instanceof ZodError) {
        const firstPath = String(error.issues[0]?.path?.[0] || '')
        if (firstPath === 'identifier') {
          setError(getText('merchant.auth.identifierRequired', 'Enter your email or username'))
        } else {
          setError(getText('common.errors.validation', 'Validation Error'))
        }
        return
      }

      if (error instanceof Error) {
        setError(resolveApiErrorMessage(error, t, 'merchant.auth.loginFailed', 'Login failed'))
        return
      }

      setError(getText('merchant.auth.loginFailed', 'Login failed'))
    }
  }

  const fillDemo = () => {
    const credentials = bootstrapStatus?.credentials
    if (!credentials) return
    setIdentifier(credentials.email)
    setPassword(credentials.password)
  }

  const shouldShowDemoCredentials = Boolean(bootstrapStatus?.showDemoCredentials && bootstrapStatus?.credentials)
  const bootstrapHint = bootstrapStatus?.requiresPasswordRotation
    ? getText('merchant.auth.bootstrapPasswordRotationHint', 'Change the initial admin password after sign-in to hide these bootstrap credentials.')
    : getText('merchant.auth.demoCredentialsHint', 'These credentials are visible because this instance is still in bootstrap or demo mode.')
  const isManagedBranding = brandingQuery.data?.mode === 'managed'
  const brandedTitle = isManagedBranding
    ? brandingQuery.data?.displayBrandName || 'Store Admin'
    : getText('merchant.auth.title', 'Jiffoo Admin')
  const brandedSubtitle = isManagedBranding
    ? brandingQuery.data?.displaySolutionName || 'AUTHENTICATION INTERFACE'
    : getText('merchant.auth.welcomeBack', 'SECURE ACCESS')
  const brandedFooter = isManagedBranding
    ? `© 2026 ${(brandingQuery.data?.displayBrandName || 'STORE ADMIN').toUpperCase()}. ALL RIGHTS RESERVED.`
    : getText('merchant.auth.copyright', '© 2026 JIFFOO. ALL RIGHTS RESERVED.')

  if (isAuthenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin" />
      </div>
    )
  }

  return (
    <div className="relative min-h-screen flex items-center justify-center bg-[#fcfdfe] p-4">
      <div className="absolute right-5 top-5 sm:right-8 sm:top-7">
        <AdminLanguageSwitcher />
      </div>
      <div className="w-full max-w-md space-y-6">
        {/* Logo and Title */}
        <div className="text-center space-y-4">
          <JiffooMark size="lg" className="justify-center" />
          <div className="space-y-2">
            <h1 className="text-3xl font-bold text-gray-900 tracking-tight">
              {brandedTitle}
            </h1>
            <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">
              {brandedSubtitle}
            </p>
          </div>
        </div>

        {/* Login Form */}
        <div className="bg-white rounded-3xl shadow-sm border border-gray-100 p-8">
          <div className="space-y-6">
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <div className="h-4 w-1 bg-blue-600 rounded-full" />
                <h2 className="text-xs font-bold text-gray-400 uppercase tracking-widest">
                  {getText('merchant.auth.signIn', 'SYSTEM ACCESS')}
                </h2>
              </div>
              <p className="text-[10px] font-medium text-gray-300 uppercase tracking-wider pl-3">
                {getText('merchant.auth.enterCredentials', 'ENTER CREDENTIALS TO PROCEED')}
              </p>
            </div>

            {error && (
              <div className="bg-red-50 border border-red-100 text-red-700 px-4 py-3 rounded-xl text-sm">
                {error}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-5">
              {/* Account identifier field */}
              <div className="space-y-3">
                <label htmlFor="identifier" className="text-[10px] font-bold text-gray-400 uppercase tracking-widest block">
                  {getText('merchant.auth.emailOrUsername', 'EMAIL OR USERNAME')}
                </label>
                <div className="relative">
                  <UserRound className="absolute left-4 top-1/2 transform -translate-y-1/2 text-gray-400 w-4 h-4" />
                  <input
                    id="identifier"
                    name="username"
                    type="text"
                    autoComplete="username"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    placeholder={getText('merchant.auth.enterEmailOrUsername', 'Enter your email or username')}
                    className="w-full pl-11 pr-4 py-3 border border-gray-100 rounded-xl focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 bg-gray-50/50 text-sm font-bold text-gray-900"
                    required
                    disabled={isLoading}
                  />
                </div>
              </div>

              {/* Password Field */}
              <div className="space-y-3">
                <label htmlFor="password" className="text-[10px] font-bold text-gray-400 uppercase tracking-widest block">
                  {getText('merchant.auth.password', 'SECURITY KEY')}
                </label>
                <div className="relative">
                  <Lock className="absolute left-4 top-1/2 transform -translate-y-1/2 text-gray-400 w-4 h-4" />
                  <input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={getText('merchant.auth.enterPassword', 'Enter your password')}
                    className="w-full pl-11 pr-11 py-3 border border-gray-100 rounded-xl focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500 bg-gray-50/50 text-sm font-bold text-gray-900"
                    required
                    disabled={isLoading}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-4 top-1/2 transform -translate-y-1/2 text-gray-400 hover:text-gray-600"
                    disabled={isLoading}
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              {/* Submit Button */}
              <Button
                type="submit"
                className="w-full h-11 rounded-xl font-semibold text-sm shadow-md shadow-blue-100 transition-all bg-blue-600 hover:bg-blue-700 mt-6"
                disabled={isLoading}
              >
                {isLoading ? (
                  <>
                    <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                    {getText('merchant.auth.signingIn', 'AUTHENTICATING...')}
                  </>
                ) : (
                  getText('merchant.auth.signIn', 'AUTHENTICATE')
                )}
              </Button>
            </form>
            <PasskeyControls surface="admin" client={apiClient} locale={locale} disabled={isLoading} onLogin={() => handleSubmit()} />

            <p className="text-center text-xs text-gray-500">
              <a href={`/${locale}/auth/forgot-password`} className="underline underline-offset-4 hover:text-gray-700">
                {getText('merchant.auth.forgotPassword', 'Forgot password?')}
              </a>
            </p>

            {isLoadingBootstrap ? (
              <div className="pt-6 border-t border-gray-50">
                <div className="flex items-center justify-center gap-2 rounded-xl border border-gray-100 bg-gray-50/50 px-4 py-3 text-xs text-gray-500">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  {getText('common.loading', 'Loading...')}
                </div>
              </div>
            ) : shouldShowDemoCredentials ? (
              <div className="pt-6 border-t border-gray-50">
                <div className="text-center space-y-3">
                  <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">
                    {getText('merchant.auth.demoCredentials', 'DEMO CREDENTIALS')}
                  </p>
                  <div className="bg-gray-50/50 rounded-xl p-4 space-y-2 text-xs border border-gray-100">
                    <div className="flex justify-between items-center">
                      <span className="text-gray-400 font-bold uppercase tracking-wider text-[10px]">
                        {getText('merchant.auth.email', 'Email')}:
                      </span>
                      <span className="font-mono text-gray-900 font-bold">{bootstrapStatus?.credentials?.email}</span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-gray-400 font-bold uppercase tracking-wider text-[10px]">
                        {getText('merchant.auth.password', 'Password')}:
                      </span>
                      <span className="font-mono text-gray-900 font-bold">{bootstrapStatus?.credentials?.password}</span>
                    </div>
                  </div>
                  <p className="text-xs text-gray-500">{bootstrapHint}</p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={fillDemo}
                    className="w-full rounded-xl border-gray-200 hover:bg-gray-50 font-semibold text-sm h-10"
                    disabled={isLoading}
                  >
                    {getText('merchant.auth.useDemoCredentials', 'USE DEMO CREDENTIALS')}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {/* Footer */}
        <div className="text-center">
          <p className="text-[10px] font-bold text-gray-400 uppercase tracking-widest">
            {brandedFooter}
          </p>
        </div>
      </div>
    </div>
  )
}
