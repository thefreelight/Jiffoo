'use client';
import { useEffect, useRef, useState } from 'react';
import type { ShopOrderListItemDTO } from 'shared';
import { apiClient, ordersApi, paymentApi } from '@/lib/api';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';
import { coreCheckout, coreOrderCanResume, corePaymentReturnUrls, type CoreOrderPayment } from '@/lib/self-hosted-checkout';

export type OrderAction = { kind: 'pay' | 'cancel'; order: ShopOrderListItemDTO };
type Method = { name: string; displayName: string; supportedCurrencies: string[] };
const strings = {
  cancel: [
    '取消订单',
    '取消訂單',
    'Cancel order',
    '注文をキャンセル',
    '주문 취소',
    'Annuler la commande',
    'Bestellung stornieren',
  ],
  confirm: [
    '确定取消这笔订单吗？',
    '確定取消這筆訂單嗎？',
    'Cancel this order?',
    'この注文をキャンセルしますか？',
    '이 주문을 취소할까요?',
    'Annuler cette commande ?',
    'Diese Bestellung stornieren?',
  ],
  back: ['返回', '返回', 'Back', '戻る', '뒤로', 'Retour', 'Zurück'],
  resume: ['继续付款', '繼續付款', 'Continue payment', '支払いを続ける', '결제 계속', 'Continuer le paiement', 'Zahlung fortsetzen'],
  pay: [
    '选择付款方式',
    '選擇付款方式',
    'Choose payment method',
    'お支払い方法',
    '결제 수단 선택',
    'Mode de paiement',
    'Zahlungsart wählen',
  ],
  retry: [
    '暂时无法完成，请刷新后重试。',
    '暫時無法完成，請重新整理後重試。',
    'Unable to continue. Refresh and try again.',
    '再読み込みしてください。',
    '새로고침 후 다시 시도하세요.',
    'Actualisez et réessayez.',
    'Bitte Seite neu laden.',
  ],
};
export function OrderActionDialog({
  action,
  onClose,
  onCancelled,
}: {
  action: OrderAction;
  onClose: () => void;
  onCancelled: () => void;
}) {
  const nav = useLocalizedNavigation();
  const selfHosted = isSelfHostedShop();
  const dialog = useRef<HTMLDialogElement>(null);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [methods, setMethods] = useState<Method[] | null>(null);
  const [coreOrder, setCoreOrder] = useState<(ShopOrderListItemDTO & CoreOrderPayment) | null>(null);
  const [instructions, setInstructions] = useState('');
  const { order, kind } = action;
  const index = ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko', 'fr', 'de'].indexOf(nav.locale);
  const t = (key: keyof typeof strings) => strings[key][index] || strings[key][2];
  const fallback = t('retry');
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    let live = true;
    if (kind === 'pay' && selfHosted) {
      void ordersApi.getOrder(order.id).then(result => {
        if (!live) return;
        if (result.success && result.data && coreOrderCanResume(result.data)) setCoreOrder(result.data);
        else setError(fallback);
      }).catch(() => { if (live) setError(fallback); });
    } else if (kind === 'pay') {
      paymentApi
        .getAvailableMethods()
        .then((result) => {
          if (!live) return;
          const allowed = result.success
            ? result.data?.filter(
                (m) => !m.supportedCurrencies?.length || m.supportedCurrencies.includes(order.currency)
              )
            : [];
          if (!allowed?.length) setError(fallback);
          setMethods(allowed || []);
        })
        .catch(() => {
          if (live) setError(fallback);
        });
    }
    return () => {
      live = false;
      node.close();
    };
  }, [kind, order.currency, order.id, selfHosted, fallback]);
  async function submit(method?: string) {
    if (busy.current || (kind === 'pay' && selfHosted && (!coreOrder || instructions || error))) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      if (kind === 'cancel') {
        const response = await ordersApi.cancelOrder(order.id, 'Cancelled by user');
        if (!response.success) throw new Error(response.error?.message || fallback);
        if (!selfHosted) window.dispatchEvent(new Event('bokmoo:offer'));
        onCancelled();
        onClose();
        return;
      }
      if (selfHosted) {
        const result = await coreCheckout.resumePayment({
          orderId: order.id, ...corePaymentReturnUrls(window.location.origin, nav.locale, order.id),
        });
        if (!result.success || !result.data?.action) throw new Error(fallback);
        const action = result.data.action;
        if (action.type === 'instructions') {
          setInstructions(action.text);
          busy.current = false;
          setPending(false);
        } else {
          const href = new URL(action.url);
          if (!['http:', 'https:'].includes(href.protocol) || href.username || href.password) throw new Error(fallback);
          window.location.assign(href.href);
        }
        return;
      }
      if (!method || !methods?.some((m) => m.name === method)) throw new Error(fallback);
      // Reuse the existing order, including its discounts. Never create a replacement order.
      const result =
        method === 'epay'
          ? await apiClient.post<{ payUrl: string }>('/payments/epay/session', { orderId: order.id })
          : await paymentApi.createSession({
              orderId: order.id,
              paymentMethod: method,
              successUrl:
                window.location.origin + nav.getHref('/order-success') + '?session_id={CHECKOUT_SESSION_ID}',
              cancelUrl: window.location.origin + nav.getHref('/orders'),
            });
      if (!result.success || !result.data) throw new Error(result.error?.message || fallback);
      const href = 'payUrl' in result.data ? result.data.payUrl : result.data.url;
      if (!href || !/^https:\/\//i.test(href)) throw new Error(fallback);
      window.location.assign(href);
    } catch (err) {
      setError(err instanceof Error ? err.message : fallback);
      busy.current = false;
      setPending(false);
    }
  }
  const price = new Intl.NumberFormat(order.currency === 'USD' ? 'en-US' : nav.locale, {
    style: 'currency',
    currency: order.currency || 'USD',
  }).format(order.totalAmount);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="order-action-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) onClose();
      }}
      className="fixed inset-0 m-auto w-[min(92vw,420px)] rounded-3xl border border-white/15 bg-[#151515] p-6 text-white shadow-2xl backdrop:bg-black/70"
    >
      <h2 id="order-action-title" className="text-xl font-semibold text-white">
        {kind === 'cancel' ? t('confirm') : t(selfHosted ? 'resume' : 'pay')}
      </h2>
      <p className="my-4 break-words text-sm text-neutral-300">
        #{order.orderNumber || order.id.slice(-8).toUpperCase()} · {price}
      </p>
      {kind === 'pay' && !error && (selfHosted ? !coreOrder : methods === null) && <p role="status">…</p>}
      {instructions && <p role="status" className="mb-4 whitespace-pre-wrap">{instructions}</p>}
      {error && (
        <p role="alert" className="mb-4 text-sm text-red-300">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-3">
        <button
          type="button"
          disabled={pending}
          onClick={onClose}
          className="rounded-full border border-white/20 px-5 py-2"
        >
          {t('back')}
        </button>
        {kind === 'cancel' ? (
          <button
            type="button"
            disabled={pending}
            onClick={() => submit()}
            className="rounded-full bg-red-100 px-5 py-2 text-red-950"
          >
            {t('cancel')}
          </button>
        ) : selfHosted ? (
          !instructions && <button
            type="button"
            disabled={pending || !coreOrder || Boolean(error)}
            onClick={() => submit()}
            className="rounded-full bg-[#e7c57d] px-5 py-2 text-black disabled:opacity-50"
          >
            {t('resume')}
          </button>
        ) : (
          methods?.map((m) => (
            <button
              key={m.name}
              disabled={pending}
              type="button"
              onClick={() => submit(m.name)}
              className="rounded-full bg-[#e7c57d] px-5 py-2 text-black"
            >
              {m.displayName || m.name}
            </button>
          ))
        )}
      </div>
    </dialog>
  );
}
