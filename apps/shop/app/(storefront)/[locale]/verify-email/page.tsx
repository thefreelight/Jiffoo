import Link from 'next/link';
import { AuthForm } from '@/components/auth-form';
import { VerifyEmailAction } from '@/components/verify-email-action';
import { messages, requireLocale } from '@/lib/catalog';
import { renderStorefrontPage } from '@/components/storefront-page';

export default async function VerifyEmailPage({ params, searchParams }: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ token?: string }>;
}) {
  const { locale } = await requireLocale((await params).locale);
  const { token } = await searchParams;
  const t = messages(locale).account;
  if (!token) return <AuthForm mode="verify-email" locale={locale} labels={t} next={`/${locale}/account`} />;
  const action = <VerifyEmailAction token={token} labels={t} locale={locale} />;
  const back = <Link className="mt-6 block text-action" href={`/${locale}/account`}>{t.back}</Link>;
  return renderStorefrontPage({ kind: 'auth', locale, mode: 'verify-email', primary: <>{action}{back}</> },
    <main className="mx-auto max-w-[432px] px-4 pb-24 pt-[72px]">{action}{back}</main>);
}
