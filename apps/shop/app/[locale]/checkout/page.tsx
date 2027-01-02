/**
 * Checkout Page for Shop Application
 *
 * Handles the checkout process with payment integration.
 * Supports i18n through the translation function.
 */

'use client';

import * as React from 'react';
import { useShopTheme } from '@/lib/themes/provider';
import { useCartStore } from '@/store/cart';
import { associateAffiliateVisitor, useAuthStore } from '@/store/auth';
import { useStoreContext } from '@/store/store';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { EasyPayQr, type ScanPayment } from './EasyPayQr';
import { apiClient, ordersApi, paymentApi } from '@/lib/api';
import { useT } from 'shared/src/i18n/react';
import { toast } from '@/components/ui/toaster';
import { LoadingState, ErrorState } from '@/components/ui/state-components';
import type { CheckoutFormData, SavedAddress } from 'shared/src/types/theme';
import type { Cart } from 'shared/src/types/cart';
import {
  clearSelectedCartItemIds,
  persistSelectedCartItemIds,
  readSelectedCartItemIds,
  reviewedCheckoutItems,
  type ReviewedLine,
} from '@/lib/checkout-selection';
import { StripeCheckoutModal } from '@/components/stripe-checkout-modal';
import { guestCheckoutAllowed, paymentFailureText, takesNoPayment, type PaymentAnswer } from '@/lib/checkout-payment';
import { isSelfHostedShop, selfHostedCart, selfHostedRequest } from '@/lib/self-hosted-commerce';
import type { CoreCheckoutItem, CoreShippingAddress } from '@/lib/self-hosted-checkout';
import { useCoreCheckoutIntent } from './core-intent';
import { CoreCheckoutReview } from './core-checkout-review';

type PaymentMethodOption = {
  name: string;
  displayName: string;
  icon?: string;
  clientConfig?: {
    publishableKey?: string;
  } | null;
};

const readLegacyStripeIntentResponse = (
  response: unknown
): { clientSecret: string; paymentIntentId: string } | null => {
  const payload = response as { clientSecret?: unknown; paymentIntentId?: unknown } | null;
  if (typeof payload?.clientSecret !== 'string' || payload.clientSecret.length === 0) {
    return null;
  }

  return {
    clientSecret: payload.clientSecret,
    paymentIntentId: typeof payload.paymentIntentId === 'string' ? payload.paymentIntentId : '',
  };
};

export default function CheckoutPage() {
  const selfHosted = isSelfHostedShop();
  const coreIntent = useCoreCheckoutIntent();
  const [coreCartReady, setCoreCartReady] = React.useState(false);
  const [coreCartError, setCoreCartError] = React.useState(false);
  const [coreDraft, setCoreDraft] = React.useState<{
    address?: CoreShippingAddress; paymentMethod: string; items: CoreCheckoutItem[];
  }>();
  const { theme, config, isLoading: themeLoading } = useShopTheme();
  const nav = useLocalizedNavigation();
  const { cart } = useCartStore();
  const { user } = useAuthStore();
  const storeContext = useStoreContext();
  const t = useT();
  const [scan, setScan] = React.useState<ScanPayment | null>(null);
  const [isProcessing, setIsProcessing] = React.useState(false);
  const [availablePaymentMethods, setAvailablePaymentMethods] = React.useState<PaymentMethodOption[]>([]);
  // True once the store answered which ways it takes payment — as opposed to the list failing to load.
  const paymentDiscovery = React.useRef<Promise<string[] | null> | null>(null);
  const [paymentMethodsAnswered, setPaymentMethodsAnswered] = React.useState(false);
  const [selectedCartItemIds, setSelectedCartItemIds] = React.useState<string[] | null>(null);

  // Stripe Elements integration state
  const [stripeClientSecret, setStripeClientSecret] = React.useState<string | null>(null);
  const [stripeOrderId, setStripeOrderId] = React.useState<string | null>(null);
  const [stripePublishableKey, setStripePublishableKey] = React.useState<string | null>(null);
  const [isStripeModalOpen, setIsStripeModalOpen] = React.useState(false);
  const [savedAddress, setSavedAddress] = React.useState<{
    email?: string;
    firstName?: string;
    lastName?: string;
    phone?: string;
    addressLine1?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    country?: string;
  } | null>(null);
  const [savedAddressList, setSavedAddressList] = React.useState<SavedAddress[]>([]);
  const fallbackStripePublishableKey = (process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || '').trim();

  // Helper function for translations with fallback. A key the catalog does not hold comes back
  // as the key itself; the shopper is given the fallback's words, never the key's.
  const getText = (key: string, fallback: string): string => {
    const text = t ? t(key) : null;
    return text && text !== key ? text : fallback;
  };

  // What the shopper is told when a payment could not be started (see paymentFailureText).
  const paymentMessage = (response: PaymentAnswer): string => paymentFailureText(response, {
    notSetUp: getText('common.errors.paymentNotSetUp', 'This store cannot take payment yet. Please try again later or contact the store.'),
    general: getText('common.errors.general', 'Something went wrong. Please try again.'),
  });

  React.useEffect(() => {
    setSelectedCartItemIds(readSelectedCartItemIds());
  }, []);

  // Remembered address: prefill checkout from the most recent order so the
  // buyer does not re-type their details every time.
  const isAuthenticated = Boolean(user);
  React.useEffect(() => {
    if (!isAuthenticated || savedAddress) return;
    let cancelled = false;
    const readLastOrderAddress = async () => {
      try {
        const response = await ordersApi.getOrders(selfHosted ? { limit: 1 } : {});
        const latest = response.data?.items?.[0]?.shippingAddress;
        if (cancelled || !latest) return;
        setSavedAddress({
          email: user?.email,
          firstName: latest.firstName,
          lastName: latest.lastName,
          phone: latest.phone,
          addressLine1: latest.addressLine1 || latest.street || latest.address,
          city: latest.city,
          state: latest.state,
          postalCode: latest.postalCode,
          country: latest.country,
        });
      } catch {
        // Prefill is best-effort.
      }
    };
    (async () => {
      if (selfHosted) {
        await readLastOrderAddress();
        return;
      }
      // Preferred source: the shopper's address book (#391) — default address
      // first. Falls back to the most recent order's shipping address.
      try {
        const bookResponse = await apiClient.get('/me/addresses');
        const bookItems = (bookResponse.data?.items ?? []) as Array<{
          id: string;
          label?: string;
          isDefault?: boolean;
          shippingAddress?: {
            name?: string;
            phone?: string;
            line1?: string;
            city?: string;
            state?: string;
            postalCode?: string;
            country?: string;
          };
        }>;
        setSavedAddressList(bookItems.map((item) => ({
          id: item.id,
          label: item.label,
          name: item.shippingAddress?.name || '',
          phone: item.shippingAddress?.phone || '',
          line1: item.shippingAddress?.line1 || '',
          city: item.shippingAddress?.city || '',
          state: item.shippingAddress?.state ?? null,
          postalCode: item.shippingAddress?.postalCode ?? null,
          country: item.shippingAddress?.country || '',
          isDefault: Boolean(item.isDefault),
        })));
        const pick = bookItems.find((item) => item.isDefault) ?? bookItems[0];
        const ship = pick?.shippingAddress;
        if (cancelled || !ship) return;
        const nameParts = (ship.name || '').trim().split(/\s+/).filter(Boolean);
        setSavedAddress({
          email: user?.email,
          firstName: nameParts[0] || '',
          lastName: nameParts.slice(1).join(' '),
          phone: ship.phone || '',
          addressLine1: ship.line1 || '',
          city: ship.city || '',
          state: ship.state || '',
          postalCode: ship.postalCode || '',
          country: ship.country || '',
        });
        return;
      } catch {
        // Address book unavailable (guest or API error) — try last order.
      }
      await readLastOrderAddress();
    })();
    return () => {
      cancelled = true;
    };
  }, [isAuthenticated, savedAddress, selfHosted, user?.email]);

  const handlePickSavedAddress = React.useCallback((address: SavedAddress) => {
    const nameParts = (address.name || '').trim().split(/\s+/).filter(Boolean);
    setSavedAddress({
      email: user?.email,
      firstName: nameParts[0] || '',
      lastName: nameParts.slice(1).join(' '),
      phone: address.phone || '',
      addressLine1: address.line1 || '',
      city: address.city || '',
      state: address.state || '',
      postalCode: address.postalCode || '',
      country: address.country || '',
    });
  }, [user?.email]);

  React.useEffect(() => {
    if (!selfHosted) return;
    let current = true;
    void selfHostedCart('GET', '/cart').then(result => {
      if (!current) return;
      if (result.success && result.data) {
        useCartStore.setState({ cart: result.data as Cart });
        setCoreCartReady(true);
      } else setCoreCartError(true);
    }).catch(() => {
      if (current) setCoreCartError(true);
    });
    return () => { current = false; };
  }, [selfHosted]);

  const selectedItems = React.useMemo(() => {
    if (!selectedCartItemIds || selectedCartItemIds.length === 0) {
      return cart.items;
    }

    const selectedIdSet = new Set(selectedCartItemIds);
    return cart.items.filter((item) => selectedIdSet.has(item.id));
  }, [cart.items, selectedCartItemIds]);
  const checkoutItems = selfHosted ? cart.items : selectedItems;

  const requireShippingAddress = React.useMemo(
    () => checkoutItems.some((item) => item.requiresShipping !== false),
    [checkoutItems]
  );
  const countriesRequireStatePostal = React.useMemo(
    () => storeContext?.checkout?.countriesRequireStatePostal || ['US', 'CA', 'AU', 'CN', 'GB'],
    [storeContext?.checkout?.countriesRequireStatePostal]
  );

  const checkoutCart = React.useMemo<Cart>(() => {
    const subtotal = checkoutItems.reduce((sum, item) => sum + item.subtotal, 0);
    const ratio = cart.subtotal > 0 ? subtotal / cart.subtotal : 0;
    const tax = Number(((cart.tax || 0) * ratio).toFixed(2));
    const shipping = Number(((cart.shipping || 0) * ratio).toFixed(2));
    const discount = Number(((cart.discount || 0) * ratio).toFixed(2));
    const total = Number((subtotal + tax + shipping - discount).toFixed(2));
    const itemCount = checkoutItems.reduce((sum, item) => sum + item.quantity, 0);

    return {
      ...cart,
      items: checkoutItems,
      subtotal,
      tax,
      shipping,
      discount,
      total,
      itemCount,
    };
  }, [cart, checkoutItems]);

  // Redirect if cart is empty. The store is asked directly: a full page load first renders with the cart
  // as the server saw it (empty), before the shopper's saved cart is taken into account, and acting on
  // that render sent everyone who opened or refreshed /checkout straight back to the cart.
  React.useEffect(() => {
    if (selfHosted && (!coreCartReady || coreDraft)) return;
    if (useCartStore.getState().cart.items.length === 0) {
      clearSelectedCartItemIds();
      nav.push('/cart');
    }
  }, [cart.items.length, nav, selfHosted, coreCartReady, coreDraft]);

  React.useEffect(() => {
    if (cart.items.length === 0) return;
    if (checkoutItems.length > 0) return;

    toast({
      title: 'Invalid Checkout Selection',
      description: 'Selected items are no longer available in cart',
      variant: 'destructive',
    });
    clearSelectedCartItemIds();
    nav.push('/cart');
  }, [cart.items.length, checkoutItems.length, nav]);

  React.useEffect(() => {
    let mounted = true;

    const loadPaymentMethods = async () => {
      try {
        const response = selfHosted
          ? await selfHostedRequest<PaymentMethodOption[]>('GET', '/payments/available-methods')
          : await paymentApi.getAvailableMethods();
        if (!mounted) return [];
        if (response.error?.code === 'ROUTE_NOT_FOUND') return null;
        if (response.success && Array.isArray(response.data)) {
          setAvailablePaymentMethods(
            response.data
              .map((method) => ({
                name: method?.name || '',
                displayName: method?.displayName || method?.name || '',
                icon: method?.icon,
                clientConfig: method?.clientConfig || null,
              }))
              .filter((method) => method.name.length > 0)
          );
          setPaymentMethodsAnswered(true);
          return response.data.map(method => method.name);
        }
      } catch (error) {
        console.warn('Failed to load available payment methods:', error);
      }
      return [];
    };

    paymentDiscovery.current = loadPaymentMethods();

    return () => {
      mounted = false;
    };
  }, [selfHosted]);

  const submitting = React.useRef(false);
  // Handle form submit
  const handleSubmit = async (data: CheckoutFormData) => {
    if (selfHosted) {
      const address = requireShippingAddress ? {
        firstName: data.firstName.trim(), lastName: data.lastName.trim(), phone: data.phone.trim(),
        addressLine1: data.addressLine1.trim(), city: data.city.trim(), country: data.country.trim(),
        ...(data.state.trim() ? { state: data.state.trim() } : {}),
        ...(data.postalCode.trim() ? { postalCode: data.postalCode.trim() } : {}),
      } : undefined;
      setCoreDraft({
        address, paymentMethod: data.paymentMethod,
        items: checkoutItems.map(({ productId, variantId, quantity }) => ({ productId, variantId, quantity })),
      });
      return;
    }
    if (submitting.current || scan) return;
    // Older stores can provide a theme-selected method without the discovery route.
    submitting.current = true;
    const methods = data.paymentMethod && paymentDiscovery.current ? await paymentDiscovery.current : [];
    if (!data.paymentMethod || (methods && !methods.includes(data.paymentMethod))) {
      submitting.current = false;
      toast({
        title: getText('common.errors.paymentUnavailable', 'Payment method unavailable. Refresh and try again.'),
        variant: 'destructive',
      });
      return;
    }
    let created = false;
    let orderAttempted = false;
    setIsProcessing(true);

    try {
      if (checkoutItems.length === 0) {
        throw new Error(getText('shop.cart.selectAtLeastOne', 'Please select at least one item to checkout'));
      }

      persistSelectedCartItemIds(checkoutItems.map((item) => item.id));

      // Every order stands on a session. A visitor without an account gets the guest one when
      // the store allows guest checkout; elsewhere the order is refused below and the shopper
      // is sent to sign in.
      if (guestCheckoutAllowed(storeContext)) {
        // Only retry session setup, under the same guest install ID. Never replay the order.
        const prepare = () => apiClient.ensureGuestSession().catch(() => false);
        if (!(await prepare())) {
          await new Promise(resolve => setTimeout(resolve, 400));
          if (!(await prepare())) {
            const zh = nav.locale.startsWith('zh');
            toast({
              title: zh ? '暂时无法开始结账' : 'Checkout unavailable',
              description: zh ? '游客会话建立失败，尚未下单。请检查网络后重试或登录。'
                : 'Could not start a guest session. No order was placed. Check your connection or sign in.',
              variant: 'destructive',
            });
            setIsProcessing(false);
            return;
          }
        }
      }

      const hasShippingAddress = [
        data.firstName,
        data.lastName,
        data.phone,
        data.addressLine1,
        data.city,
        data.state,
        data.country,
        data.postalCode,
      ].some((value) => value.trim().length > 0);

      const normalizedEmail = data.email.trim();

      const reviewed = (data as CheckoutFormData & { quotedItems?: ReviewedLine[] }).quotedItems;
      const lines = reviewedCheckoutItems(checkoutItems, reviewed);
      if (!lines) {
        throw new Error(nav.locale.startsWith('zh') ? '商品或数量已变动，请重新确认。' : 'Review the updated items before paying.');
      }
      // 1. Create order
      orderAttempted = true;
      const orderResponse = await ordersApi.createOrder({
        items: lines,
        shippingAddress: hasShippingAddress
          ? {
            firstName: data.firstName.trim(),
            lastName: data.lastName.trim(),
            phone: data.phone.trim(),
            addressLine1: data.addressLine1.trim(),
            city: data.city.trim(),
            state: data.state.trim(),
            country: data.country.trim(),
            postalCode: data.postalCode.trim(),
          }
          : undefined,
        customerEmail: normalizedEmail.length > 0 ? normalizedEmail : undefined,
        // eSIM reuse: the theme's "use my existing eSIM" selector pins the
        // order to an ICCID already provisioned for this account; the BOSS
        // fulfillment hook forwards it so the plan tops up that profile
        // instead of paying a fresh provisioning fee.
        esimIccid: typeof data.esimIccid === 'string' && /^\d{10,22}$/.test(data.esimIccid)
          ? data.esimIccid
          : undefined,
        locale: nav.locale,
        affiliateCode: typeof data.promoCode === 'string' && data.promoCode.trim()
          ? data.promoCode.trim().toUpperCase()
          : undefined,
      });

      if (['UNAUTHORIZED', 'AUTH_REQUIRED', 'TOKEN_EXPIRED'].includes(orderResponse?.error?.code ?? '')) {
        // Nothing was ordered. The shopper's picks stay in the cart and move to the account on
        // sign-in, which is where this goes — and back to the checkout afterwards.
        try { sessionStorage.setItem('redirectAfterLogin', nav.getHref('/checkout')); } catch { /* storage disabled */ }
        toast({
          title: getText('common.errors.orderFailed', 'Order failed'),
          description: getText('common.errors.signinRequired', 'Sign in to continue'),
          variant: 'destructive',
        });
        setIsProcessing(false);
        nav.push('/auth/login');
        return;
      }
      if (!orderResponse || !orderResponse.success || !orderResponse.data) {
        const failure = orderResponse?.error;
        const reason = typeof failure === 'object' && failure ? failure : undefined;
        const code = reason?.code;
        const detail = code === 'INSUFFICIENT_STOCK'
          ? getText('common.errors.checkoutStock', 'Insufficient stock. Update your cart.')
          : code === 'SHIPPING_ADDRESS_REQUIRED'
            ? getText('common.errors.checkoutAddress', 'Complete your shipping address.')
            : reason?.message || orderResponse?.message;
        throw new Error(detail || getText('common.errors.general', 'Failed to create order'));
      }

      const order = orderResponse.data as { id: string };
      const orderId = order.id;
      if (!orderId) throw new Error('Missing order ID');
      created = true;
      // Attribute a referral click at the moment of checkout: the buyer may
      // never pass through the login action, so this is the last reliable
      // moment to bind the visitor cookie to the account.
      try {
        await associateAffiliateVisitor();
      } catch {
        // Attribution is best-effort; never block checkout.
      }

      // Easy-pay: Alipay / WeChat through the store's own gateway. The core opens the gateway's
      // casher page on a route of its own; the shopper is sent straight there.
      if (data.paymentMethod === 'epay') {
        const easyPay = await apiClient.post<{ payUrl?: string; amount?: string }>('/payments/epay/session', { orderId });
        const payUrl = easyPay?.data?.payUrl;
        if (!easyPay?.success || !payUrl) {
          throw new Error(paymentMessage(easyPay));
        }
        setIsProcessing(false);
        const target = new URL(payUrl);
        if (target.protocol !== 'https:') throw new Error('Invalid payment session response');
        if (target.hostname === 'qr.alipay.com') {
          if (payUrl.length > 1024) throw new Error('Invalid payment session response');
          setScan({ orderId, url: payUrl, amount: easyPay.data?.amount });
          return;
        }
        window.location.href = payUrl;
        return;
      }

      // Check for native Stripe direct-intent flow
      if (data.paymentMethod === 'stripe') {
        const stripeMethod = availablePaymentMethods.find((method) => method.name === 'stripe');
        const publishableKey =
          stripeMethod?.clientConfig?.publishableKey?.trim() ||
          fallbackStripePublishableKey;
        // Hosted Stripe checkout does not require a browser publishable key.
        if (publishableKey) {
          try {
            const intentResponse = await paymentApi.createIntent({ orderId });
            const intentData = intentResponse?.data || readLegacyStripeIntentResponse(intentResponse);

            if (!intentResponse || !intentResponse.success || !intentData?.clientSecret) {
              throw new Error(paymentMessage(intentResponse));
            }

            setStripePublishableKey(publishableKey);
            setStripeClientSecret(intentData.clientSecret);
            setStripeOrderId(orderId);
            setIsStripeModalOpen(true);
            setIsProcessing(false);
            return; // Modal now assumes control
          } catch (intentError) {
            // Native Cloudflare cores do not implement /payments/create-intent.
            // Fall through to the hosted checkout-session redirect below so
            // storefront checkout keeps working on native instances.
            console.warn('Stripe direct-intent flow unavailable, falling back to hosted checkout session:', intentError);
          }
        }
      }

      // 2. Create a hosted checkout session. Cloudflare-native cores
      // implement POST /payments/sessions; the platform unified gateway uses
      // /payments/create-session. Try the native shape first so storefront
      // checkout works on native instances, then fall back to the gateway.
      const sessionPayload = {
        paymentMethod: data.paymentMethod,
        orderId: orderId,
        successUrl: `${window.location.origin}${nav.getHref('/order-success')}?session_id={CHECKOUT_SESSION_ID}`,
        cancelUrl: `${window.location.origin}${nav.getHref('/checkout')}`
      };

      let sessionData: any = null;
      try {
        const nativeSession = await apiClient.post('/payments/sessions', sessionPayload);
        if (nativeSession?.success && nativeSession.data) {
          sessionData = nativeSession.data;
        }
      } catch (nativeSessionError) {
        console.warn('Native checkout session unavailable, falling back to unified gateway:', nativeSessionError);
      }

      if (!sessionData) {
        const paymentResponse = await paymentApi.createSession(sessionPayload);

        if (!paymentResponse || !paymentResponse.success || !paymentResponse.data) {
          throw new Error(paymentMessage(paymentResponse));
        }
        sessionData = paymentResponse.data;
      }
      const paymentUrl = sessionData.url || sessionData.data?.url;

      if (paymentUrl) {
        window.location.href = paymentUrl;
      } else {
        throw new Error('Invalid payment session response');
      }
    } catch (error: unknown) {
      const general = getText('common.errors.general', 'Something went wrong. Please try again.');
      const detail = error instanceof Error ? error.message : '';
      toast({
        title: created
          ? getText('common.errors.paymentStartFailed', getText('common.errors.orderFailed', 'Order created. Payment did not start.'))
          : getText('common.errors.orderFailed', 'Order not confirmed'),
        description: detail && (!orderAttempted || detail !== general) && detail !== 'Missing order ID' && detail !== 'Invalid payment session response'
          ? detail
          : getText('common.errors.checkOrders', 'Check your orders before trying again.'),
        variant: 'destructive',
      });
      setIsProcessing(false);
    } finally {
      submitting.current = false;
    }
  };

  // Handle back navigation
  const handleBack = () => {
    nav.push('/cart');
  };

  if (scan) return <EasyPayQr payment={scan} zh={nav.locale.startsWith('zh')} navigate={nav.push} />;

  // Theme loading state - use unified LoadingState component
  if (themeLoading) {
    return (
      <LoadingState
        type="spinner"
        message={getText('common.actions.loading', 'Loading...')}
        fullPage
      />
    );
  }

  if (selfHosted && !coreCartReady) {
    return coreCartError
      ? <ErrorState message={getText('common.errors.checkoutUnavailable', 'Unable to load the checkout cart.')} fullPage />
      : <LoadingState type="spinner" message={getText('common.actions.loading', 'Loading...')} fullPage />;
  }

  // Cart is empty, waiting for redirect
  if (!coreDraft && (cart.items.length === 0 || checkoutItems.length === 0)) {
    return null;
  }

  // If theme component is unavailable, use ErrorState fallback
  if (!theme?.components?.CheckoutPage) {
    const NotFoundComponent = theme?.components?.NotFound;
    if (NotFoundComponent) {
      return (
        <NotFoundComponent
          route="/checkout"
          message={getText('common.errors.checkoutUnavailable', 'Checkout component unavailable')}
          config={config}
          onGoHome={() => nav.push('/')}
          t={t}
        />
      );
    }

    return (
      <ErrorState
        title={getText('common.errors.themeUnavailable', 'Theme Component Unavailable')}
        message={getText('common.errors.checkoutUnavailable', 'Unable to load checkout component')}
        onGoHome={() => nav.push('/')}
        fullPage
      />
    );
  }

  // The store takes no payment at the moment. Said here, before an order is made that could never
  // be paid — only once the store has answered which ways it takes payment.
  if (!coreDraft && takesNoPayment(paymentMethodsAnswered, availablePaymentMethods)) {
    return (
      <ErrorState
        title={getText('common.errors.paymentUnavailable', 'Payment unavailable')}
        message={getText('common.errors.paymentNotSetUp', 'This store cannot take payment yet. Please try again later or contact the store.')}
        onGoHome={() => nav.push('/')}
        fullPage
      />
    );
  }

  // Render with theme component
  const CheckoutPageComponent = theme.components.CheckoutPage;

  const form = (
    <CheckoutPageComponent
        cart={checkoutCart}
        isLoading={false}
        isProcessing={isProcessing}
        config={config}
        requireShippingAddress={requireShippingAddress}
        countriesRequireStatePostal={countriesRequireStatePostal}
        currentUserEmail={user?.email}
        savedAddress={savedAddress}
        savedAddresses={savedAddressList}
        onPickSavedAddress={handlePickSavedAddress}
        locale={nav.locale}
        t={t}
        availablePaymentMethods={availablePaymentMethods}
        onSubmit={handleSubmit}
        onBack={handleBack}
    />
  );

  return (
    <>
      {selfHosted ? <div hidden={Boolean(coreDraft)}>{form}</div> : form}
      {coreDraft && (
        <CoreCheckoutReview
          locale={nav.locale}
          items={coreDraft.items}
          shippingAddress={coreDraft.address}
          initialPaymentMethod={coreDraft.paymentMethod}
          purchaseOriginId={coreIntent}
          onBack={() => setCoreDraft(undefined)}
          text={getText}
        />
      )}
      <StripeCheckoutModal
        isOpen={isStripeModalOpen}
        onOpenChange={setIsStripeModalOpen}
        publishableKey={stripePublishableKey || fallbackStripePublishableKey}
        clientSecret={stripeClientSecret || ''}
        orderId={stripeOrderId || ''}
      />
    </>
  );
}
