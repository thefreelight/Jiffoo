'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type { ShopLocale } from '@/lib/locale';
import { availabilityFetch } from '@/lib/client-availability';
import { storefrontMessages } from '@/lib/storefront-messages';
import { transactionTransport } from '@/lib/transaction-transport';

export async function startGuestCart() {
  const result = await availabilityFetch('/bff/checkout/guest/sessions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'browser' }),
  });
  if (!result.ok) throw new Error('Guest checkout session unavailable');
}

export const guestCopy = {
  en: { guest: 'Continue as a guest', merge: 'Merge guest cart', recover: 'Find a guest order', signIn: 'Sign in', failed: 'Could not complete the request. Review the details or try again.', choice: 'Choose how to continue', email: 'Email', number: 'Order number', request: 'Send recovery email', accepted: 'If the details match an eligible order, we will send an email.', claim: 'Claim order', claimTitle: 'Add this order to your signed-in account?', confirmClaim: 'Confirm claim', claimLink: 'Request a claim link' },
  'zh-Hans': { guest: '以游客身份继续', merge: '合并游客购物车', recover: '找回游客订单', signIn: '登录', failed: '无法完成请求，请核对信息或重试。', choice: '选择继续方式', email: '邮箱', number: '订单号', request: '发送找回邮件', accepted: '如果信息对应一笔符合条件的订单，我们会发送邮件。', claim: '领取订单', claimTitle: '将此订单加入当前登录的账户？', confirmClaim: '确认领取', claimLink: '申请领取链接' },
  'zh-Hant': { guest: '以訪客身分繼續', merge: '合併訪客購物車', recover: '找回訪客訂單', signIn: '登入', failed: '無法完成請求，請核對資料或重試。', choice: '選擇繼續方式', email: '電郵', number: '訂單編號', request: '傳送找回郵件', accepted: '如果資料符合一筆合資格的訂單，我們會傳送郵件。', claim: '領取訂單', claimTitle: '將這筆訂單加入目前登入的帳戶？', confirmClaim: '確認領取', claimLink: '申請領取連結' },
};

export function GuestCheckoutActions({ locale, merge }: { locale: ShopLocale; merge?: { guestRevision: string; customerRevision: string } }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const copy = guestCopy[locale];
  async function run() {
    if (busy) return;
    setBusy(true); setError('');
    try {
      if (merge) {
        const result = await transactionTransport((path, init) => availabilityFetch('/bff' + path, init)).mergeCarts(merge);
        if (result.status === 409) { router.refresh(); setError(storefrontMessages(locale).checkout.priceChanged); return; }
        if (!result.ok) throw new Error('Cart merge failed');
        window.dispatchEvent(new Event('cart-updated'));
      } else await startGuestCart();
      router.refresh();
    } catch { setError(copy.failed); }
    finally { setBusy(false); }
  }
  return <section className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 p-4" aria-label={copy.choice}>
    <button type="button" className="rounded border border-line px-4 py-2" disabled={busy} onClick={() => void run()}>{merge ? copy.merge : copy.guest}</button>
    {!merge && <Link href={`/${locale}/login?next=${encodeURIComponent(`/${locale}/cart`)}`}>{copy.signIn}</Link>}
    <Link href={`/${locale}/guest-order`}>{copy.recover}</Link>
    {error && <p role="alert">{error}</p>}
  </section>;
}
