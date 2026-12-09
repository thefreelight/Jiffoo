import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ALL_TIME,
  customRange,
  localDay,
  presetRange,
  rangeLabel,
  rangeQuery,
  type OrderRangePreset,
} from '../../lib/order-created-range';
// The reader on the other side of the request: what a period sends has to be what it accepts.
import { parseOrderCreatedRange } from '../../../../packages/shared/src/domain/orders';

// The days are the browser's own. A whole-hour zone eight ahead of UTC, so that a day's
// first and last moment are visibly not midnight in UTC.
const zone = process.env.TZ;
beforeAll(() => { process.env.TZ = 'Asia/Shanghai'; });
afterAll(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const NOW = new Date(2026, 11, 9, 15, 30);
const PERIODS: OrderRangePreset[] = ['today', 'last7', 'last30', 'thisMonth', 'lastMonth'];

describe('a named period', () => {
  it('is every order until one is chosen, and then sends nothing', () => {
    expect(ALL_TIME).toEqual({ preset: 'all' });
    expect(rangeQuery(ALL_TIME)).toEqual({});
    expect(presetRange('all', NOW)).toEqual({ preset: 'all' });
  });

  it('is today, as one whole day in the zone the browser is in', () => {
    expect(presetRange('today', NOW)).toEqual({
      preset: 'today',
      fromDay: '2026-12-09',
      toDay: '2026-12-09',
      createdFrom: '2026-12-08T16:00:00.000Z',
      createdTo: '2026-12-09T15:59:59.999Z',
    });
  });

  it('counts the last seven and the last thirty days with today', () => {
    expect(presetRange('last7', NOW)).toMatchObject({ fromDay: '2026-12-03', toDay: '2026-12-09' });
    expect(presetRange('last30', NOW)).toMatchObject({ fromDay: '2026-11-10', toDay: '2026-12-09' });
  });

  it('is whole months for the two month periods', () => {
    expect(presetRange('thisMonth', NOW)).toMatchObject({ fromDay: '2026-12-01', toDay: '2026-12-31' });
    expect(presetRange('lastMonth', NOW)).toMatchObject({ fromDay: '2026-11-01', toDay: '2026-11-30' });
    // February as it is, twenty-eight days in 2026.
    expect(presetRange('thisMonth', new Date(2026, 1, 15, 9))).toMatchObject({ fromDay: '2026-02-01', toDay: '2026-02-28' });
  });

  it('crosses the end of a month, and of a year', () => {
    expect(presetRange('last7', new Date(2026, 11, 3, 9))).toMatchObject({ fromDay: '2026-11-27', toDay: '2026-12-03' });
    expect(presetRange('lastMonth', new Date(2026, 0, 15, 9))).toMatchObject({ fromDay: '2025-12-01', toDay: '2025-12-31' });
  });
});

describe('two dates', () => {
  it('are one whole day when they are the same day', () => {
    const same = customRange('2026-12-09', '2026-12-09');
    expect(same).toEqual({
      ok: true,
      filter: {
        preset: 'custom',
        fromDay: '2026-12-09',
        toDay: '2026-12-09',
        createdFrom: '2026-12-08T16:00:00.000Z',
        createdTo: '2026-12-09T15:59:59.999Z',
      },
    });
  });

  it('are needed both', () => {
    expect(customRange('', '2026-12-31')).toEqual({ ok: false, reason: 'incomplete' });
    expect(customRange('2026-12-01', '')).toEqual({ ok: false, reason: 'incomplete' });
  });

  it('refuse a first day after the last, and offer no period then', () => {
    expect(customRange('2026-12-31', '2026-12-01')).toEqual({ ok: false, reason: 'reversed' });
  });

  it('refuse a day that is not in the calendar', () => {
    expect(customRange('2026-02-30', '2026-12-01')).toEqual({ ok: false, reason: 'incomplete' });
    expect(customRange('12/1/2026', '2026-12-31')).toEqual({ ok: false, reason: 'incomplete' });
  });
});

describe('what a period sends and what the button says', () => {
  it('the two moments of the period and nothing else', () => {
    expect(rangeQuery(presetRange('lastMonth', NOW))).toEqual({
      createdFrom: '2026-10-31T16:00:00.000Z',
      createdTo: '2026-11-30T15:59:59.999Z',
    });
  });

  it.each(PERIODS)('is accepted by the core for %s, ends included', (preset) => {
    const sent = rangeQuery(presetRange(preset, NOW));
    expect(parseOrderCreatedRange(sent.createdFrom, sent.createdTo)).toEqual({ range: sent, error: null });
  });

  it('names the period and its days, or the days alone when they were typed', () => {
    expect(rangeLabel(ALL_TIME, '全部时间', '2026-12-09')).toBe('全部时间');
    expect(rangeLabel(presetRange('today', NOW), '今天', '2026-12-09')).toBe('今天 · 12/9');
    expect(rangeLabel(presetRange('last7', NOW), '近 7 天', '2026-12-09')).toBe('近 7 天 · 12/3 - 12/9');
    const custom = customRange('2026-12-01', '2026-12-31');
    expect(custom.ok && rangeLabel(custom.filter, '自定义...', '2026-12-09')).toBe('12/1 - 12/31');
  });

  it('writes the year of a day in another year', () => {
    const overNewYear = customRange('2025-12-25', '2026-01-05');
    expect(overNewYear.ok && rangeLabel(overNewYear.filter, '自定义...', '2026-12-09')).toBe('12/25/2025 - 1/5');
  });

  it('finds the day of a moment in the browser\u2019s zone', () => {
    // Four in the morning of the 9th in Shanghai is still the 8th in UTC.
    expect(localDay(new Date('2026-12-08T16:00:00.000Z'))).toBe('2026-12-09');
  });
});

describe('a day the clock is turned back in', () => {
  it('lasts an hour longer, and the period follows the clock', () => {
    process.env.TZ = 'America/New_York';
    try {
      // The night of 1 November 2026, when the clock goes back there: a day of 25 hours.
      expect(presetRange('today', new Date(2026, 10, 1, 12))).toMatchObject({
        createdFrom: '2026-11-01T04:00:00.000Z',
        createdTo: '2026-11-02T04:59:59.999Z',
      });
    } finally {
      process.env.TZ = 'Asia/Shanghai';
    }
  });
});
