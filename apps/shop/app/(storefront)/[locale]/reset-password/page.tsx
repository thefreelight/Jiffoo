import { AuthForm } from '@/components/auth-form';
import { messages, requireLocale } from '@/lib/catalog';
import { PasswordRecoveryLinks } from '@/components/password-recovery-links';
import { safeNextPath } from '@/lib/auth-contract';

export default async function ResetPasswordPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ token?: string | string[]; next?: string | string[] }>;
}) {
  const { locale } = await requireLocale((await params).locale);
  const { token, next } = await searchParams;
  const labels = messages(locale).account;
  const destination = safeNextPath(next, locale);
  return typeof token === 'string' && token
    ? <AuthForm mode="reset-password" locale={locale} labels={labels} next={destination} token={token} />
    : <main className="mx-auto max-w-md px-4 py-12">
      <h1 className="text-2xl font-semibold">{labels.reset}</h1>
      <p className="mt-3 text-subtle">{labels.verificationFailed}</p>
      <PasswordRecoveryLinks locale={locale} next={destination} sendReset={labels.sendReset} />
    </main>;
}
