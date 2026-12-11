import { describe, expect, it } from 'vitest';
import {
  ORDER_STATUS_CARDS,
  ORDER_STATUS_CHOICES,
  statusFilterOf,
  statusQuery,
  statusesOf,
  type OrderStatusFilter,
} from '../../lib/order-status';
// The reader on the other side of the request: what a figure sends has to be what the back-end accepts.
import { parseOrderStatuses } from '../../../../packages/shared/src/domain/orders';

describe('the statuses the orders list is read over', () => {
  it('is every order until a figure or a menu line is chosen, and then sends nothing', () => {
    expect(statusQuery('all')).toEqual({});
  });

  it('counts, for each figure, exactly the statuses its filter asks the list for', () => {
    // The fault this replaces: the "completed" figure counted completed and delivered orders, while
    // its menu line asked for the completed ones alone, and the list beside the figure read 0.
    expect(statusesOf('unpaid')).toEqual(['PENDING']);
    expect(statusesOf('unshipped')).toEqual(['PAID', 'PROCESSING']);
    expect(statusesOf('completed')).toEqual(['COMPLETED', 'DELIVERED']);
    expect(statusesOf('cancelled')).toEqual(['CANCELLED']);
    for (const card of ORDER_STATUS_CARDS) {
      const counted = statusesOf(card);
      // Every figure but the first counts some statuses; the first is every order and sends none.
      expect(statusQuery(card).statuses).toBe(counted.length ? counted.join(',') : undefined);
    }
  });

  it('names the figures and the finer lines of the menu once each', () => {
    const ids = ORDER_STATUS_CHOICES.map((choice) => choice.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ORDER_STATUS_CHOICES.map((choice) => choice.labelKey)).size).toBe(ORDER_STATUS_CHOICES.length);
    // Every figure can be chosen from the menu too, and the figures are the order they are drawn in.
    for (const card of ORDER_STATUS_CARDS) expect(ids).toContain(card);
    expect(ORDER_STATUS_CARDS).toEqual(['all', 'unpaid', 'unshipped', 'completed', 'cancelled']);
  });

  it('sends what the back-end reads back as the same statuses', () => {
    for (const choice of ORDER_STATUS_CHOICES) {
      const query = statusQuery(choice.id as OrderStatusFilter);
      if (!query.statuses) continue;
      expect(parseOrderStatuses(query.statuses, null)).toEqual({ statuses: [...statusesOf(choice.id as OrderStatusFilter)], error: null });
    }
  });

  it('reads a line of the menu back to its filter, and anything else as every order', () => {
    expect(statusFilterOf('completed')).toBe('completed');
    expect(statusFilterOf('COMPLETED')).toBe('all');
    expect(statusFilterOf('')).toBe('all');
  });
});
