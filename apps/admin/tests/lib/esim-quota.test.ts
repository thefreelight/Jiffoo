import { describe, expect, it } from 'vitest';
import { esimQuotaOf, formatMb } from '../../lib/esim-quota';
import type { CustomerEsim } from '../../lib/api';

/** One eSIM as the eSIM platform reports it, which the core passes through as it is.
 *  The figures are the ones the platform's own documentation shows for this answer. */
const expired: CustomerEsim = {
  iccid: '70000001',
  quotaTotalMb: 2048,
  quotaUsedMb: 676.5,
  quotaExpiresAt: '2026-12-22T01:56:05.000+00:00',
  quotaState: 'EXPIRED',
};

describe('the quota of an eSIM, figure by figure', () => {
  it('reads the figures off what the platform reported', () => {
    const quota = esimQuotaOf(expired);
    expect(quota.totalMb).toBe(2048);
    expect(quota.usedMb).toBe(676.5);
    expect(quota.remainingMb).toBe(1371.5);
    expect(quota.usedShare).toBeCloseTo(676.5 / 2048, 12);
    expect(quota.expiresAt).toBe('2026-12-22T01:56:05.000+00:00');
    expect(quota.state).toBe('EXPIRED');
  });

  it('shows a plan never used yet as whole, with no expiry to count from', () => {
    expect(esimQuotaOf({ iccid: '70000002', quotaTotalMb: 3072, quotaUsedMb: 0, quotaExpiresAt: null, quotaState: 'NOT_ACTIVATED' }))
      .toEqual({ totalMb: 3072, usedMb: 0, remainingMb: 3072, usedShare: 0, expiresAt: null, state: 'NOT_ACTIVATED' });
  });

  it('gives no figure where the platform gave none', () => {
    expect(esimQuotaOf({ iccid: '70000003' })).toEqual({ totalMb: null, usedMb: null, remainingMb: null, usedShare: null, expiresAt: null, state: null });
    // One figure alone says nothing about the other two.
    expect(esimQuotaOf({ iccid: '70000003', quotaTotalMb: 1024 })).toMatchObject({ totalMb: 1024, usedMb: null, remainingMb: null, usedShare: null });
  });

  it('never shows a negative remainder or more used than the plan holds', () => {
    expect(esimQuotaOf({ iccid: '1', quotaTotalMb: 1024, quotaUsedMb: 1100 })).toMatchObject({ remainingMb: 0, usedShare: 1 });
    // An empty plan has no share to speak of.
    expect(esimQuotaOf({ iccid: '1', quotaTotalMb: 0, quotaUsedMb: 0 })).toMatchObject({ remainingMb: 0, usedShare: null });
  });

  it('reads a figure the platform spells out, and refuses one that is no figure', () => {
    expect(esimQuotaOf({ iccid: '1', quotaTotalMb: '2048', quotaUsedMb: '676.5' })).toMatchObject({ totalMb: 2048, usedMb: 676.5 });
    for (const notAFigure of ['abc', -5, '', true, Number.NaN]) {
      expect(esimQuotaOf({ iccid: '1', quotaTotalMb: notAFigure as never, quotaUsedMb: 1 }).totalMb, String(notAFigure)).toBeNull();
    }
  });

  it('names only the four states the platform has, whatever the case they come in', () => {
    expect(esimQuotaOf({ iccid: '1', quotaState: 'active' }).state).toBe('ACTIVE');
    expect(esimQuotaOf({ iccid: '1', quotaState: 'EXHAUSTED' }).state).toBe('EXHAUSTED');
    expect(esimQuotaOf({ iccid: '1', quotaState: 'PAUSED' }).state).toBeNull();
    expect(esimQuotaOf({ iccid: '1', quotaState: null }).state).toBeNull();
  });
});

describe('a quota figure as it is written', () => {
  it('is megabytes up to a gigabyte and gigabytes from there on, without trailing zeros', () => {
    expect(formatMb(0)).toBe('0 MB');
    expect(formatMb(676.54)).toBe('676.5 MB');
    expect(formatMb(1023.76)).toBe('1023.8 MB');
    expect(formatMb(1024)).toBe('1 GB');
    expect(formatMb(1536)).toBe('1.5 GB');
    expect(formatMb(3072)).toBe('3 GB');
  });
});
