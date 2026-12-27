import { ZodError } from 'zod';

// Keep this preflight in sync with the notification v3 verifyReceipt output contract.
const maxReceiptEvents = 100;

export function notificationReceiptOutputLimitError(value: unknown): ZodError | undefined {
  if (value && typeof value === 'object' && 'outcome' in value && value.outcome === 'verified'
      && 'events' in value && Array.isArray(value.events) && value.events.length > maxReceiptEvents) {
    return new ZodError([{ code: 'too_big', type: 'array', maximum: maxReceiptEvents, inclusive: true,
      exact: false, path: ['events'], message: 'Array must contain at most 100 element(s)' }]);
  }
}
