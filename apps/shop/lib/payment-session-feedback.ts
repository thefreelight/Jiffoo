import { getNamespaceMessages } from 'shared/src/i18n/messages';
import type { common } from 'shared/src/i18n/messages/en/common';
import type { ShopLocale } from './locale';

const orderCopy = {
  en: { closed: 'This order no longer accepts payment.', paid: 'This order is already paid.', method: 'This payment channel is unavailable for this order.' },
  'zh-Hans': { closed: '此订单已不能付款。', paid: '此订单已付款。', method: '此订单无法使用该支付渠道。' },
  'zh-Hant': { closed: '此訂單已不能付款。', paid: '此訂單已付款。', method: '此訂單無法使用該付款渠道。' },
} as const;

export function paymentSessionFeedback(code: unknown, locale: ShopLocale, fallback: string) {
  const { errors } = getNamespaceMessages(locale, 'common') as typeof common;
  const copy = orderCopy[locale];
  switch (code) {
    case 'PAYMENT_OUTCOME_UNKNOWN': return { checkOrder: true, message: errors.paymentOutcomeUnknown };
    case 'PAYMENT_REQUIRES_REVIEW': return { checkOrder: true, message: errors.paymentRequiresReview };
    case 'PAYMENT_ATTEMPT_OPEN': return { checkOrder: true, message: errors.paymentAttemptOpen };
    case 'PAYMENT_SESSION_STILL_CHARGEABLE': return { checkOrder: true, message: errors.paymentSessionStillChargeable };
    case 'ORDER_ALREADY_PAID': return { checkOrder: true, message: copy.paid };
    case 'ORDER_NOT_PAYABLE': return { checkOrder: true, message: copy.closed };
    case 'PAYMENT_METHOD_MISMATCH':
    case 'PAYMENT_PLUGIN_NOT_ENABLED':
    case 'PLUGIN_DISABLED': return { checkOrder: true, message: copy.method };
    case 'PAYMENT_IDEMPOTENCY_CONFLICT': return { checkOrder: true, message: fallback };
    case 'PAYMENT_REFERENCE_REQUIRED': return { checkOrder: false, message: errors.paymentReferenceRequired };
    default: return { checkOrder: false, message: fallback };
  }
}

export function paymentSessionDestination(action: unknown, instructionsPath: string): string | undefined {
  if (!action || typeof action !== 'object' || !('type' in action)) return;
  if (action.type === 'instructions') return instructionsPath;
  if (action.type !== 'redirect' || !('url' in action) || typeof action.url !== 'string') return;
  try {
    const url = new URL(action.url);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href;
  } catch { /* No navigation from an invalid provider response. */ }
}
