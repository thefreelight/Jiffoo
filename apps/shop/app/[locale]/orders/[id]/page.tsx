/**
 * Order Detail Page for Shop Application
 *
 * Displays detailed information about a specific order.
 * Supports i18n through the translation function.
 */

'use client';

import { OrderActionDialog, type OrderAction } from '../order-action';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useParams } from 'next/navigation';
import { useShopTheme } from '@/lib/themes/provider';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { useToast } from '@/hooks/use-toast';
import { ordersApi } from '@/lib/api';
import { isSelfHostedShop } from '@/lib/self-hosted-commerce';
import { coreCheckout, coreOrderCanResume, type CoreOrderPayment } from '@/lib/self-hosted-checkout';
import { ShopOrderDetailDTO, PaymentStatus } from 'shared';
import { useT } from 'shared/src/i18n/react';

export default function OrderDetailPage() {
  const params = useParams();
  const { theme, config, isLoading: themeLoading } = useShopTheme();
  const nav = useLocalizedNavigation();
  const { toast } = useToast();
  const t = useT();
  const orderId = params?.id as string;

  const selfHosted = isSelfHostedShop();
  const [order, setOrder] = useState<(ShopOrderDetailDTO & CoreOrderPayment) | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [paymentCheckFailed, setPaymentCheckFailed] = useState(false);
  const returnCheck = useRef<{ id: string; result: Promise<boolean> } | null>(null);

  // Helper function for translations with fallback
  const getText = useCallback(
    (key: string, fallback: string): string => {
      const value = t?.(key);
      return value && value !== key ? value : fallback;
    },
    [t]
  );

  const fetchOrder = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      let response = await ordersApi.getOrder(orderId);
      const paymentId = response.success ? response.data?.paymentId : undefined;
      if (selfHosted && paymentId && new URLSearchParams(window.location.search).get('payment') === 'return') {
        if (returnCheck.current?.id !== paymentId) {
          const verified = coreCheckout.verifyPayment(paymentId).then(result =>
            result.success && result.data?.orderId === response.data?.id, () => false);
          returnCheck.current = { id: paymentId, result: verified };
        }
        if (await returnCheck.current.result) {
          const updated = await ordersApi.getOrder(orderId);
          setPaymentCheckFailed(!updated.success || !updated.data);
          if (updated.success && updated.data) response = updated;
        } else {
          setPaymentCheckFailed(true);
        }
      } else {
        setPaymentCheckFailed(false);
      }

      if (response.success && response.data) {
        setOrder(response.data);
      } else {
        setError(
          response.error?.message ||
            (typeof response.error === 'string' ? response.error : undefined) ||
            getText('shop.orders.fetchFailed', 'Failed to fetch order details')
        );
      }
    } catch (err: unknown) {
      setError(
        (err as { message?: string }).message ||
          getText('shop.orders.fetchFailed', 'Failed to fetch order details')
      );
    } finally {
      setLoading(false);
    }
  }, [orderId, getText, selfHosted]);

  useEffect(() => {
    if (orderId) {
      fetchOrder();
    }
  }, [orderId, fetchOrder]);

  const [action, setAction] = useState<OrderAction | null>(null);
  const cancelled = () => {
    toast({ title: getText('shop.orders.orderCancelled', 'Order cancelled') });
    void fetchOrder();
  };

  // Theme loading state
  if (themeLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-solid border-current border-r-transparent" />
          <p className="mt-4 text-sm text-gray-600">{getText('common.actions.loading', 'Loading...')}</p>
        </div>
      </div>
    );
  }

  // If theme component is not available, use NotFound fallback
  if (!theme?.components?.OrderDetailPage) {
    const NotFoundComponent = theme?.components?.NotFound;
    if (NotFoundComponent) {
      return (
        <NotFoundComponent
          route={`/orders/${orderId}`}
          message={getText('common.errors.componentUnavailable', 'Order detail page component is not available')}
          config={config}
          locale={nav.locale}
          t={t}
          onGoHome={() => nav.push('/')}
        />
      );
    }

    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-red-600">
            {getText('common.errors.themeUnavailable', 'Theme Component Unavailable')}
          </h1>
          <p className="mt-2 text-sm text-gray-600">
            {getText('common.errors.componentUnavailable', 'Unable to load order detail page component')}
          </p>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <div className="inline-block h-8 w-8 animate-spin rounded-full border-4 border-solid border-current border-r-transparent" />
          <p className="mt-4 text-sm text-gray-600">{getText('common.actions.loading', 'Loading...')}</p>
        </div>
      </div>
    );
  }

  if (error || !order) {
    const NotFoundComponent = theme?.components?.NotFound;
    if (NotFoundComponent) {
      return (
        <NotFoundComponent
          route={`/orders/${orderId}`}
          message={error || getText('shop.orders.notFound', 'The order you are looking for does not exist.')}
          config={config}
          locale={nav.locale}
          t={t}
          onGoHome={() => nav.push('/orders')}
        />
      );
    }

    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-red-600">{getText('shop.orders.notFound', 'Order Not Found')}</h1>
          <p className="mt-2 text-sm text-gray-600">
            {error || getText('shop.orders.notFoundDescription', 'The order you are looking for does not exist.')}
          </p>
        </div>
      </div>
    );
  }

  // Render with theme component
  const OrderDetailPageComponent = theme.components.OrderDetailPage;

  return (
    <>
      <OrderDetailPageComponent
        order={order}
        isLoading={loading}
        config={config}
        locale={nav.locale}
        t={t}
        onCancelOrder={
          order.status === 'PENDING' && order.paymentStatus === 'PENDING'
            ? async () => setAction({ kind: 'cancel', order })
            : undefined
        }
        onBackToOrders={() => nav.push('/orders')}
      />
      {selfHosted && (paymentCheckFailed || order.paymentInstructions || coreOrderCanResume(order)) && (
        <section aria-label={getText('shop.orders.payment', 'Order payment')} className="mx-auto max-w-4xl space-y-3 px-4 py-5">
          {paymentCheckFailed && (
            <p role="status">{getText('shop.orders.paymentStatusUnknown', 'Payment status could not be confirmed. Refresh this order before continuing.')}</p>
          )}
          {order.paymentInstructions && order.paymentStatus === 'PENDING' && (
            <p className="whitespace-pre-wrap">{order.paymentInstructions}</p>
          )}
          {!paymentCheckFailed && coreOrderCanResume(order) && (
            <button type="button" className="rounded border px-4 py-2" onClick={() => setAction({ kind: 'pay', order })}>
              {getText('shop.orders.continuePayment', 'Continue payment')}
            </button>
          )}
        </section>
      )}
      {action && <OrderActionDialog action={action} onClose={() => setAction(null)} onCancelled={cancelled} />}
    </>
  );
}
