import { describe, expect, it } from 'vitest';
import { AdminApiError } from '../../lib/api';
import {
  KIND_ACTION_LINES,
  KIND_LINES,
  ORDER_KIND_FILTERS,
  canMarkOrders,
  kindForExport,
  kindQuery,
  keepsKindDialogOpen,
  orderKindOf,
  otherKinds,
} from '../../lib/order-kind';

// What an order is for the store's figures — a sale, a gift or a test — as the
// orders pages read it off what the core answers, and offer to change it.
describe('what an order is for the figures', () => {
  it('reads the kind an order comes with, and nothing where the core sends none', () => {
    expect(orderKindOf({ kind: 'normal' })).toBe('normal');
    expect(orderKindOf({ kind: 'gift' })).toBe('gift');
    expect(orderKindOf({ kind: 'test' })).toBe('test');
    // A core from before kinds existed, or a kind this admin does not know.
    expect(orderKindOf({})).toBeNull();
    expect(orderKindOf({ kind: 'sample' })).toBeNull();
    expect(orderKindOf(undefined)).toBeNull();
  });

  it('offers the setting only where the core said it can mark orders', () => {
    expect(canMarkOrders([{ kind: 'normal' }, {}])).toBe(true);
    expect(canMarkOrders([{ kind: 'gift' }])).toBe(true);
    // Orders without a kind, and an empty list, say nothing.
    expect(canMarkOrders([{}, {}])).toBe(false);
    expect(canMarkOrders([])).toBe(false);
  });

  it('offers the kinds an order can still be made into, and never the one it has', () => {
    expect(otherKinds('normal')).toEqual(['gift', 'test']);
    expect(otherKinds('gift')).toEqual(['test', 'normal']);
    expect(otherKinds('test')).toEqual(['gift', 'normal']);
  });

  it('asks the list for one kind, and for nothing in particular otherwise', () => {
    expect(kindQuery('all')).toEqual({});
    expect(kindQuery('gift')).toEqual({ kind: 'gift' });
    expect(kindQuery('test')).toEqual({ kind: 'test' });
  });

  it('writes the kind in the export as a sale, a gift or a test', () => {
    expect(kindForExport('normal')).toBe('sale');
    // An order without a kind is a sale: nothing else marks an order.
    expect(kindForExport(null)).toBe('sale');
    expect(kindForExport('gift')).toBe('gift');
    expect(kindForExport('test')).toBe('test');
  });

  it('steps the dialog aside for a refusal, and keeps it only for a request that got no answer', () => {
    // The core answered, and its answer is final for this order: the message shows on the page.
    expect(keepsKindDialogOpen(new AdminApiError('This order has no payment record', 'ORDER_HAS_NO_PAYMENT_RECORD'))).toBe(false);
    expect(keepsKindDialogOpen(new AdminApiError('Permission required: orders.write', 'FORBIDDEN'))).toBe(false);
    // Nothing came back: there is a request to send again.
    expect(keepsKindDialogOpen(new AdminApiError('Network Error', 'REQUEST_FAILED'))).toBe(true);
    expect(keepsKindDialogOpen(new AdminApiError('An unexpected error occurred', 'UNKNOWN_ERROR'))).toBe(true);
    expect(keepsKindDialogOpen(new TypeError('fetch failed'))).toBe(true);
  });

  it('names every kind, what it can be made into, and lists each in the filter', () => {
    for (const kind of ['normal', 'gift', 'test'] as const) {
      expect(KIND_LINES[kind].nameKey).toBe(`merchant.orders.kind.${kind}`);
      expect(KIND_LINES[kind].fallback).toMatch(/[\u4e00-\u9fff]/);
      // The action is named apart from the kind itself, and the dialog's title apart from the action.
      expect(KIND_ACTION_LINES[kind].nameKey).not.toBe(KIND_LINES[kind].nameKey);
      expect(KIND_ACTION_LINES[kind].titleKey).not.toBe(KIND_ACTION_LINES[kind].nameKey);
    }
    // Every kind of order, then each kind named as the pages name it.
    expect(ORDER_KIND_FILTERS.map((option) => option.value)).toEqual(['all', 'normal', 'gift', 'test']);
    expect(ORDER_KIND_FILTERS.slice(1).map((option) => option.labelKey)).toEqual([
      KIND_LINES.normal.nameKey, KIND_LINES.gift.nameKey, KIND_LINES.test.nameKey,
    ]);
  });
});
