import type { EventKey } from '@jiffoo/shared';

export const CORE_EVENT_TARGET = 'core';

export const CORE_SUBSCRIPTION_VERSIONS = Object.freeze({
  'order.cancelled': 1,
  'order.confirmed': 1,
  'order.fulfilled': 1,
  'order.refunded': 1,
  'payment.succeeded': 1,
} as const satisfies Partial<Record<EventKey, number>>);

export function hasCoreSubscription(type: string, version: number): boolean {
  return Object.hasOwn(CORE_SUBSCRIPTION_VERSIONS, type)
    && (CORE_SUBSCRIPTION_VERSIONS[type as keyof typeof CORE_SUBSCRIPTION_VERSIONS] === version
      || version === 2 && (type === 'order.cancelled' || type === 'order.fulfilled' || type === 'order.refunded'));
}
