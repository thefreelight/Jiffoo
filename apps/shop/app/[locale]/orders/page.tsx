/**
 * Orders Page for Shop Application
 *
 * Displays user's order history with pagination.
 * Supports i18n through the translation function.
 */

'use client';

import { OrderActionDialog, type OrderAction } from './order-action';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useShopTheme } from '@/lib/themes/provider';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { ordersApi } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { useT } from 'shared/src/i18n/react';
import type { PageResult } from 'shared/src';
import type { ShopOrderListItemDTO } from 'shared';

export default function OrdersPage() {
  const { theme, config, isLoading: themeLoading } = useShopTheme();
  const nav = useLocalizedNavigation();
  const { toast } = useToast();
  const t = useT();

  const [orders, setOrders] = useState<ShopOrderListItemDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  // Helper function for translations with fallback
  const getText = useCallback(
    (key: string, fallback: string): string => {
      const value = t?.(key);
      return value && value !== key ? value : fallback;
    },
    [t]
  );

  const [filters, setFilters] = useState({ statusGroup: 'all', search: '' });
  const sequence = useRef(0);
  const changeFilter = useCallback((statusGroup: string, search: string) => {
    sequence.current++;
    setCurrentPage(1);
    setFilters({ statusGroup, search });
  }, []);
  const fetchOrders = useCallback(async () => {
    const request = ++sequence.current;
    try {
      setLoading(true);
      setError(null);
      const response = await ordersApi.getOrders({
        page: currentPage,
        limit: 10,
        statusGroup: filters.statusGroup === 'all' ? undefined : filters.statusGroup,
        search: filters.search.trim() || undefined,
      });
      if (request !== sequence.current) return;

      if (response.success && response.data) {
        // Backend now returns PageResult format: { items, page, limit, total, totalPages }
        const responseData = response.data as PageResult<ShopOrderListItemDTO>;
        setOrders(responseData.items);
        setTotalPages(Math.max(1, responseData.totalPages || 1));
        if (currentPage > 1 && !responseData.items.length)
          setCurrentPage(Math.max(1, responseData.totalPages || 1));
      } else {
        setError(response.error?.message || getText('common.errors.general', 'Failed to fetch orders'));
      }
    } catch (err: unknown) {
      if (request !== sequence.current) return;
      setError(
        (err as { message?: string }).message || getText('common.errors.general', 'Failed to fetch orders')
      );
    } finally {
      if (request === sequence.current) setLoading(false);
    }
  }, [getText, currentPage, filters]);

  useEffect(() => {
    const timer = window.setTimeout(() => void fetchOrders(), filters.search ? 250 : 0);
    return () => {
      window.clearTimeout(timer);
      sequence.current++;
    };
  }, [fetchOrders, filters.search]);

  const [action, setAction] = useState<OrderAction | null>(null);
  const cancelled = () => {
    toast({ title: getText('shop.orders.orderCancelled', 'Order cancelled') });
    void fetchOrders();
  };

  // Handle order click
  const handleOrderClick = (orderId: string) => {
    nav.push(`/orders/${orderId}`);
  };

  // Handle page change
  const handlePageChange = (page: number) => {
    setCurrentPage(page);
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

  // If theme component is unavailable, use NotFound fallback
  if (!theme?.components?.OrdersPage) {
    const NotFoundComponent = theme?.components?.NotFound;
    if (NotFoundComponent) {
      return (
        <NotFoundComponent
          route="/orders"
          message={getText('common.errors.componentUnavailable', 'Orders page component unavailable')}
          config={config}
          onGoHome={() => nav.push('/')}
          t={t}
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
            {getText('common.errors.componentUnavailable', 'Unable to load orders page component')}
          </p>
        </div>
      </div>
    );
  }

  // Render with theme component
  const OrdersPageComponent = theme.components.OrdersPage;

  return (
    <>
      <OrdersPageComponent
        orders={orders}
        isLoading={loading}
        error={error}
        currentPage={currentPage}
        totalPages={totalPages}
        config={config}
        locale={nav.locale}
        t={t}
        onOrderClick={handleOrderClick}
        onPageChange={handlePageChange}
        onFilterChange={changeFilter}
        onNavigate={(path) => nav.push(path)}
        onResumePayment={(id) => {
          const order = orders.find((o) => o.id === id && o.status === 'PENDING' && o.paymentStatus === 'PENDING');
          if (order) setAction({ kind: 'pay', order });
        }}
        onCancelOrder={async (id) => {
          const order = orders.find((o) => o.id === id && o.status === 'PENDING' && o.paymentStatus === 'PENDING');
          if (order) setAction({ kind: 'cancel', order });
        }}
      />
      {action && <OrderActionDialog action={action} onClose={() => setAction(null)} onCancelled={cancelled} />}
    </>
  );
}
