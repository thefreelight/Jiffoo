'use client';

import { useSyncExternalStore } from 'react';
import { formatStoreDate } from 'shared/store-time';
import type { ShopLocale } from '@/lib/locale';
import { storefrontMessages } from '@/lib/storefront-messages';

const labels = {
  en: { remaining: 'Time remaining', passed: 'The displayed payment deadline has passed. Refresh to check the order status.' },
  'zh-Hans': { remaining: '剩余付款时间', passed: '显示的付款截止时间已过，请刷新核对订单状态。' },
  'zh-Hant': { remaining: '剩餘付款時間', passed: '顯示的付款截止時間已過，請重新整理查看訂單狀態。' },
} as const;

function subscribe(notify: () => void) {
  const timer = window.setInterval(notify, 1000);
  document.addEventListener('visibilitychange', notify);
  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', notify);
  };
}
const currentSecond = () => Math.floor(Date.now() / 1000);
const serverTime = () => null;

export function OrderPaymentDeadline({ deadline, locale, timezone }: {
  deadline: string; locale: ShopLocale; timezone: string;
}) {
  const now = useSyncExternalStore<number | null>(subscribe, currentSecond, serverTime);
  const expires = Date.parse(deadline);
  if (!Number.isFinite(expires)) return null;
  const remaining = now === null ? null : Math.max(0, Math.ceil(expires / 1000) - now);
  const clock = remaining === null ? null : [Math.floor(remaining / 3600), Math.floor(remaining / 60) % 60, remaining % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
  return <div className="space-y-1">
    <p>{storefrontMessages(locale).orders.payBefore} <time dateTime={deadline}>{formatStoreDate(deadline, locale, timezone)}</time></p>
    {remaining === 0 ? <p role="status">{labels[locale].passed}</p>
      : clock && <p role="timer" aria-live="off" className="text-sm tabular-nums">{labels[locale].remaining} {clock}</p>}
  </div>;
}
