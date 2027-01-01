import React from 'react';
import { Eye, EyeOff, Loader2, ArrowRight } from 'lucide-react';
import type { LoginPageProps } from 'shared/src/types/theme';
import { AUTH, authBrand, authErrorText, authText, pageLocale, withBrand, type AuthCopy } from '../lib/auth-copy';
import { readySocialProviders, SocialAuthButtons } from './SocialAuthButtons';

import { HeroMistyBackdrop } from './HeroMistyBackdrop';
import { HeroFloatingCard } from './CardArt';

export function LoginPage({
  isLoading,
  error,
  config,
  locale,
  onSubmit,
  onOAuthClick,
  onAppleOAuthClick,
  onFacebookOAuthClick,
  socialAuthStatus,
  passkeyControl,
  onNavigateToRegister,
  onNavigateToForgotPassword,
}: LoginPageProps) {
  const brand = authBrand(config);
  const language = pageLocale(locale);
  const say = (copy: AuthCopy) => authText(language, copy);
  const socialProviders = readySocialProviders(socialAuthStatus, {
    google: onOAuthClick,
    apple: onAppleOAuthClick,
    facebook: onFacebookOAuthClick,
  });
  const [email, setEmail] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [showPassword, setShowPassword] = React.useState(false);
  const emailRef = React.useRef<HTMLInputElement>(null);
  const passwordRef = React.useRef<HTMLInputElement>(null);

  const handleAutofill = (setter: (value: string) => void) => (
    event: React.AnimationEvent<HTMLInputElement>,
  ) => {
    if (event.animationName === 'onAutoFillStart') {
      setter(event.currentTarget.value);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const emailValue = emailRef.current?.value || email;
    const passwordValue = passwordRef.current?.value || password;
    if (!emailValue || !passwordValue) return;
    await onSubmit(emailValue, passwordValue);
  };

  const errorText = authErrorText(language, error);
  return (
    <div className="bm-access">
      <div className="bm-access-art" aria-hidden="true">
        <HeroMistyBackdrop />
        <HeroFloatingCard label={brand} />
      </div>
      <div className="bm-access-content">
        <h1>{say(AUTH.welcomeBack)}</h1>
        <div className="bm-access-keys">{passkeyControl}</div>
        <div className="bm-access-body">
          {socialProviders.length > 0 && (
            <SocialAuthButtons
              className="bm-access-social"
              providers={socialProviders}
              isLoading={isLoading}
              onGoogle={() => onOAuthClick('google')}
              onApple={onAppleOAuthClick}
              onFacebook={onFacebookOAuthClick}
            />
          )}
          {(socialProviders.length > 0 || passkeyControl) && (
            <div className="bm-access-divider">{say(AUTH.orEmail)}</div>
          )}
          <form onSubmit={handleSubmit}>
            {errorText && <div className="bm-access-error" role="alert" data-purpose="auth-error">{errorText}</div>}
            <label htmlFor="bm-email">{say(AUTH.email)}</label>
            <input id="bm-email" name="email" ref={emailRef} type="email" autoComplete="username"
              value={email} onChange={event => setEmail(event.target.value)} required
              onAnimationStart={handleAutofill(setEmail)} placeholder="you@example.com" disabled={isLoading} />
            <div className="bm-access-label">
              <label htmlFor="bm-password">{say(AUTH.password)}</label>
              <button className="bm-access-link" type="button" onClick={onNavigateToForgotPassword} disabled={isLoading}>
                {say(AUTH.forgotPassword)}
              </button>
            </div>
            <div className="bm-access-password">
              <input id="bm-password" name="password" ref={passwordRef} type={showPassword ? 'text' : 'password'}
                value={password} onChange={event => setPassword(event.target.value)}
                onAnimationStart={handleAutofill(setPassword)} placeholder="••••••••"
                autoComplete="current-password" required disabled={isLoading} />
              <button type="button" className="bm-access-eye" aria-label={say(showPassword ? AUTH.hidePassword : AUTH.showPassword)}
                onClick={() => setShowPassword(value => !value)} disabled={isLoading}>
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            <button type="submit" className="bm-access-submit" disabled={isLoading}>
              {isLoading ? <><Loader2 className="animate-spin" size={18} />{say(AUTH.signingIn)}</>
                : <>{say(AUTH.signIn)}<ArrowRight aria-hidden="true" size={18} /></>}
            </button>
          </form>
          <div className="bm-access-register">
            <span>{withBrand(say(AUTH.newToBrand), brand)}</span>
            <button className="bm-access-link" type="button" onClick={onNavigateToRegister} disabled={isLoading}>
              {say(AUTH.createAccount)}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
