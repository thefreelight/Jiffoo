/**
 * Order Success Page for Shop Application
 *
 * Displays order confirmation after successful payment.
 * Supports i18n through the translation function.
 */

'use client';

import * as React from 'react';
import { Suspense } from 'react';
import { useShopTheme } from '@/lib/themes/provider';
import { useSearchParams } from 'next/navigation';
import { useCartStore } from '@/store/cart';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { apiClient, paymentApi } from '@/lib/api';
import { useT } from 'shared/src/i18n/react';
import {
  clearSelectedCartItemIds,
  readSelectedCartItemIds,
} from '@/lib/checkout-selection';

function OrderSuccessContent() {
  const query = useSearchParams();
  const sessionId = query?.get('session_id') ?? '';
  const returnedId = query?.get('orderId') ?? '';
  return <VerifiedReturn key={JSON.stringify([sessionId, returnedId])} sessionId={sessionId} returnedId={returnedId} />;
}

function VerifiedReturn({ sessionId, returnedId }: { sessionId: string; returnedId: string }) {
  const { theme, config, isLoading: themeLoading } = useShopTheme();
  const nav = useLocalizedNavigation();
  const push = nav.push;
  const { clearCart, removeItem } = useCartStore();
  const t = useT();
  const [orderNumber, setOrderNumber] = React.useState<string>('');
  const [orderId, setOrderId] = React.useState<string>('');
  const [isVerifying, setIsVerifying] = React.useState(true);

  // Helper function for translations with fallback
  const getText = (key: string, fallback: string): string => {
    return t ? t(key) : fallback;
  };

  const clearPurchasedItems = React.useCallback(async (selectedOnly = false) => {
    const selectedItemIds = readSelectedCartItemIds();

    try {
      if (selectedItemIds && selectedItemIds.length > 0) {
        for (const itemId of selectedItemIds) {
          try {
            await removeItem(itemId);
          } catch (error) {
            console.warn('Failed to remove purchased cart item:', itemId, error);
          }
        }
      } else if (!selectedOnly) {
        await clearCart();
      }
    } finally {
      clearSelectedCartItemIds();
    }
  }, [clearCart, removeItem]);

  React.useEffect(() => {
    if (returnedId && !sessionId) {
      let current = true;
      const verifyOrder = async () => {
        try {
          const result = await apiClient.get<{ id: string; paymentStatus: string; orderNumber?: string; status?: string }>(
            '/orders/' + encodeURIComponent(returnedId),
          );
          if (!current) return;
          if (!result.success || result.data?.id !== returnedId || result.data.paymentStatus !== 'PAID' ||
              result.data.status === 'CANCELLED') {
            push('/orders');
            return;
          }
          setOrderId(returnedId);
          setOrderNumber(result.data.orderNumber || returnedId);
          setIsVerifying(false);
          await clearPurchasedItems();
        } catch {
          if (current) push('/orders');
        }
      };
      void verifyOrder();
      return () => { current = false; };
    }
    if (!sessionId || !/^[a-zA-Z0-9_-]+$/.test(sessionId)) {
      push('/orders');
      return;
    }
    let current = true;
    const verify = async () => {
      try {
        const response = await paymentApi.verifySession(sessionId);
        if (!current) return;
        const data = response.data;
        if (!response.success || !data?.orderId || data.status !== 'paid' ||
            data.sessionId !== sessionId || (returnedId && returnedId !== data.orderId)) {
          push('/orders');
          return;
        }
        setOrderId(data.orderId);
        setOrderNumber(data.orderNumber || data.orderId);
        setIsVerifying(false);
        // Refreshes and returns from another tab have no purchase selection.
        // They must not clear an unrelated cart.
        await clearPurchasedItems(true);
      } catch {
        if (current) push('/orders');
      }
    };
    void verify();
    return () => { current = false; };
  }, [sessionId, returnedId, clearPurchasedItems, push]);

  if (isVerifying) {
    return <p role="status" className="p-8 text-center">{nav.locale.startsWith('zh') ? '正在核对付款状态…' : 'Checking payment…'}</p>;
  }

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

  // If theme component is unavailable, use NotFound fallback
  if (!theme?.components?.OrderSuccessPage) {
    const NotFoundComponent = theme?.components?.NotFound;
    if (NotFoundComponent) {
      return (
        <NotFoundComponent
          route="/order-success"
          message={getText('common.errors.componentUnavailable', 'Order success page component unavailable')}
          config={config}
          onGoHome={() => nav.push('/')}
          t={t}
        />
      );
    }

    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-red-600">{getText('common.errors.themeUnavailable', 'Theme Component Unavailable')}</h1>
          <p className="mt-2 text-sm text-gray-600">{getText('common.errors.componentUnavailable', 'Unable to load order success page component')}</p>
        </div>
      </div>
    );
  }

  // Render with theme component
  const OrderSuccessPageComponent = theme.components.OrderSuccessPage;

  return (
    <OrderSuccessPageComponent
      orderNumber={orderNumber}
      order={orderId ? { id: orderId } : null}
      isVerifying={isVerifying}
      config={config}
      locale={nav.locale}
      t={t}
      onContinueShopping={() => nav.push('/products')}
      onViewOrders={() => nav.push('/orders')}
    />
  );
}

export default function OrderSuccessPage() {
  const t = useT();
  const getText = (key: string, fallback: string): string => {
    return t ? t(key) : fallback;
  };

  return (
    <Suspense fallback={<div>{getText('common.actions.loading', 'Loading...')}</div>}>
      <OrderSuccessContent />
    </Suspense>
  );
}
