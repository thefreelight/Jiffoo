import { describe, expect, it } from 'vitest';
import type { ApiResponse } from 'shared';
import { getMessages } from '../../../packages/shared/src/i18n/messages';
import {
  guestCheckoutAllowed,
  isPaymentNotSetUp,
  paymentFailureText,
  takesNoPayment,
} from '@/lib/checkout-payment';

// The checkout's decisions about who may order and what a shopper is told when a payment cannot
// start. A visitor without an account used to press "pay" and be told that something went wrong,
// in words that named a translation key; these rules are what replaced that.

const TEXTS = {
  notSetUp: 'This store cannot take payment yet.',
  general: 'Something went wrong.',
};

describe('what a shopper is told when a payment cannot start', () => {
  it('a store that has not set up its payment says so, whichever way the core names it', () => {
    for (const code of ['EPAY_NOT_CONFIGURED', 'PAYMENT_METHOD_NOT_CONFIGURED']) {
      const answer: ApiResponse = { success: false, error: { code, message: 'Easy-pay channel is not configured' } };
      expect(isPaymentNotSetUp(answer)).toBe(true);
      expect(paymentFailureText(answer, TEXTS)).toBe(TEXTS.notSetUp);
    }
  });

  it('any other reason is given in the core\'s own words', () => {
    expect(paymentFailureText({ success: false, error: { code: 'EPAY_GATEWAY_ERROR', message: 'Easy-pay gateway unreachable' } } as ApiResponse, TEXTS))
      .toBe('Easy-pay gateway unreachable');
    expect(paymentFailureText({ success: false, message: 'Payment declined' } as ApiResponse, TEXTS)).toBe('Payment declined');
  });

  it('falls back to the general words when there is nothing more specific', () => {
    expect(paymentFailureText(undefined, TEXTS)).toBe(TEXTS.general);
    expect(paymentFailureText(null, TEXTS)).toBe(TEXTS.general);
    expect(paymentFailureText({ success: false, error: { code: 'EPAY_SESSION_ERROR', message: '' } } as ApiResponse, TEXTS)).toBe(TEXTS.general);
  });
});

describe('who may order', () => {
  it('a visitor without an account may order only where the store says so, explicitly', () => {
    expect(guestCheckoutAllowed({ checkout: { guestCheckout: true } })).toBe(true);
    expect(guestCheckoutAllowed({ checkout: { guestCheckout: false } })).toBe(false);
    expect(guestCheckoutAllowed({ checkout: {} })).toBe(false);
    expect(guestCheckoutAllowed({})).toBe(false);
    expect(guestCheckoutAllowed(null)).toBe(false);
    expect(guestCheckoutAllowed(undefined)).toBe(false);
  });
});

describe('a store that takes no payment', () => {
  it('stops the checkout only once the store answered, and the answer is none', () => {
    expect(takesNoPayment(true, [])).toBe(true);
    expect(takesNoPayment(true, [{ name: 'epay' }])).toBe(false);
  });

  it('a list that failed to load is not an answer: the checkout goes on as before', () => {
    expect(takesNoPayment(false, [])).toBe(false);
  });
});

describe('the words these decisions use exist in every language the storefront speaks', () => {
  // The same path the translation context takes: the message set of the locale, read by key.
  const keys = ['orderFailed', 'paymentUnavailable', 'paymentNotSetUp', 'signinRequired', 'general'];
  for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'de', 'fr', 'ja', 'ko'] as const) {
    it(locale, () => {
      const errors = getMessages(locale).common?.errors as Record<string, unknown> | undefined;
      expect(errors).toBeTruthy();
      for (const key of keys) {
        expect(typeof errors?.[key], `${locale} common.errors.${key}`).toBe('string');
        expect(String(errors?.[key]).length, `${locale} common.errors.${key}`).toBeGreaterThan(0);
      }
    });
  }

  it('says "not set up" in the words of the shopper\'s language', () => {
    expect((getMessages('zh-Hans').common?.errors as Record<string, string>).paymentNotSetUp).toBe('店铺尚未开通付款，请稍后再试或联系客服。');
    expect((getMessages('zh-Hans').common?.errors as Record<string, string>).orderFailed).toBe('下单失败');
  });
});
