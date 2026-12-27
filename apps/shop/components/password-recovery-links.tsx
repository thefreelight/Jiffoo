import Link from 'next/link';
import { recoveryNavigation } from '@/lib/auth-contract';
import type { ShopLocale } from '@/lib/locale';
import { storefrontMessages } from '@/lib/storefront-messages';

export function PasswordRecoveryLinks({ locale, next, sendReset }: {
  locale: ShopLocale;
  next: string;
  sendReset: string;
}) {
  const href = recoveryNavigation(locale, next);
  const t = storefrontMessages(locale).s4;
  return <div className="mt-5 flex flex-wrap gap-x-5 gap-y-2">
    <Link href={href.forgotPassword} className="underline">{sendReset}</Link>
    <Link href={href.login} className="text-subtle underline">{t.backLogin}</Link>
  </div>;
}
