import type { PaymentAccountIdentity } from '@jiffoo/shared';
import { ApiError } from '@/utils/api-errors';
import { samePaymentAccount } from './provider-account';

export type PurchasePaymentPolicy = { classification?: string | null; checkoutTerms?: unknown; checkoutQuoteId?: string | null; advancedOrderVersion?: number | null; paymentMethod?: string | null };

function frozenPaymentTerms(order: PurchasePaymentPolicy) {
  return order.checkoutTerms && typeof order.checkoutTerms === 'object' && !Array.isArray(order.checkoutTerms)
    ? order.checkoutTerms as { paymentAccount?: Partial<PaymentAccountIdentity>; paymentAccounts?: Array<{ method: string; account: PaymentAccountIdentity }> } : undefined;
}

export function frozenOrderPaymentMethods(order: PurchasePaymentPolicy): string[] {
  if (order.advancedOrderVersion !== 1) return order.paymentMethod ? [order.paymentMethod] : [];
  return [...new Set((frozenPaymentTerms(order)?.paymentAccounts ?? []).map(entry => entry.method))].sort();
}

export function assertOrderPaymentAccount(order: PurchasePaymentPolicy, account: PaymentAccountIdentity, method?: string) {
  const terms = frozenPaymentTerms(order);
  const selected = order.advancedOrderVersion === 1 && method
    ? terms?.paymentAccounts?.find(entry => entry.method === method)?.account
    : terms?.paymentAccount;
  if (order.classification === 'TEST' && account.environment !== 'test') throw new ApiError('PAYMENT_METHOD_MISMATCH');
  if (!selected) {
    if (order.checkoutQuoteId || order.classification === 'TEST') throw new ApiError('PAYMENT_METHOD_MISMATCH');
    return;
  }
  if (typeof selected.namespace !== 'string' || typeof selected.merchantAccount !== 'string'
    || !['test', 'live'].includes(selected.environment || '') || !samePaymentAccount(selected as PaymentAccountIdentity, account)) {
    throw new ApiError('PAYMENT_METHOD_MISMATCH');
  }
}
