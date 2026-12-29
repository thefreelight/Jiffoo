import type { PaymentAccountIdentity } from '@jiffoo/shared';
import { ApiError } from '@/utils/api-errors';
import { samePaymentAccount } from './provider-account';

export type PurchasePaymentPolicy = { classification?: string | null; checkoutTerms?: unknown; checkoutQuoteId?: string | null };

export function assertOrderPaymentAccount(order: PurchasePaymentPolicy, account: PaymentAccountIdentity) {
  const terms = order.checkoutTerms && typeof order.checkoutTerms === 'object' && !Array.isArray(order.checkoutTerms)
    ? order.checkoutTerms as { paymentAccount?: Partial<PaymentAccountIdentity> } : undefined;
  const selected = terms?.paymentAccount;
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
