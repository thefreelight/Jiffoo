import assert from 'node:assert/strict';
import test from 'node:test';
import { esimQuotaOf, formatMb, quotaStateLabel } from './quota';
import type { EsimAsset } from '../api';

/** One eSIM as the eSIM platform reports it, which the core passes through as it is.
 *  The figures are the ones the platform's own documentation shows for this answer. */
const expired: EsimAsset = {
  iccid: '70000001',
  status: 'ACTIVE',
  quotaTotalMb: 2048,
  quotaUsedMb: 676.5,
  quotaExpiresAt: '2026-12-22T01:56:05.000+00:00',
  quotaState: 'EXPIRED',
};

test('the quota of an eSIM is read figure by figure off what the platform reported', () => {
  const quota = esimQuotaOf(expired);
  assert.equal(quota.totalMb, 2048);
  assert.equal(quota.usedMb, 676.5);
  assert.equal(quota.remainingMb, 1371.5);
  assert.ok(Math.abs((quota.usedShare ?? -1) - 676.5 / 2048) < 1e-12);
  assert.equal(quota.expiresAt, '2026-12-22T01:56:05.000+00:00');
  assert.equal(quota.state, 'EXPIRED');
});

test('a plan never used yet is shown whole, with no expiry to count from', () => {
  assert.deepEqual(
    esimQuotaOf({ iccid: '70000002', quotaTotalMb: 3072, quotaUsedMb: 0, quotaExpiresAt: null, quotaState: 'NOT_ACTIVATED' }),
    { totalMb: 3072, usedMb: 0, remainingMb: 3072, usedShare: 0, expiresAt: null, state: 'NOT_ACTIVATED' },
  );
});

test('no figure where the platform gave none — and nothing at all from a core that sends no quota', () => {
  const nothing = { totalMb: null, usedMb: null, remainingMb: null, usedShare: null, expiresAt: null, state: null };
  assert.deepEqual(esimQuotaOf({ iccid: '70000003' }), nothing);
  // One figure alone says nothing about the other two.
  assert.deepEqual(esimQuotaOf({ iccid: '70000003', quotaTotalMb: 1024 }), { ...nothing, totalMb: 1024 });
  // An older core answers the eSIM as it did before the quota was known: the card must not read it as figures.
  assert.deepEqual(esimQuotaOf({ iccid: '70000003', status: 'ACTIVE', currentPackage: 'Japan 3GB' }), nothing);
});

test('never a negative remainder or more used than the plan holds', () => {
  assert.equal(esimQuotaOf({ iccid: '1', quotaTotalMb: 1024, quotaUsedMb: 1100 }).remainingMb, 0);
  assert.equal(esimQuotaOf({ iccid: '1', quotaTotalMb: 1024, quotaUsedMb: 1100 }).usedShare, 1);
  // An empty plan has no share to speak of.
  assert.equal(esimQuotaOf({ iccid: '1', quotaTotalMb: 0, quotaUsedMb: 0 }).usedShare, null);
});

test('a figure spelled out is read; a blank or a non-figure is no figure', () => {
  const spelled = esimQuotaOf({ iccid: '1', quotaTotalMb: '2048', quotaUsedMb: '676.5' });
  assert.equal(spelled.totalMb, 2048);
  assert.equal(spelled.usedMb, 676.5);
  for (const notAFigure of ['abc', -5, '', '  ', true, Number.NaN]) {
    assert.equal(esimQuotaOf({ iccid: '1', quotaTotalMb: notAFigure as never, quotaUsedMb: 1 }).totalMb, null, String(notAFigure));
  }
});

test('only the four states the platform has, whatever the case they come in', () => {
  assert.equal(esimQuotaOf({ iccid: '1', quotaState: 'active' }).state, 'ACTIVE');
  assert.equal(esimQuotaOf({ iccid: '1', quotaState: ' exhausted ' }).state, 'EXHAUSTED');
  assert.equal(esimQuotaOf({ iccid: '1', quotaState: 'PAUSED' }).state, null);
  assert.equal(esimQuotaOf({ iccid: '1', quotaState: null }).state, null);
});

test('a figure is megabytes up to a gigabyte and gigabytes from there on, without trailing zeros', () => {
  assert.equal(formatMb(0), '0 MB');
  assert.equal(formatMb(676.54), '676.5 MB');
  assert.equal(formatMb(1023.87), '1023.9 MB');
  assert.equal(formatMb(1024), '1 GB');
  assert.equal(formatMb(1536), '1.5 GB');
  assert.equal(formatMb(3072), '3 GB');
});

test('the state of the plan is named in every storefront locale, never as the raw enum', () => {
  const states = ['NOT_ACTIVATED', 'ACTIVE', 'EXHAUSTED', 'EXPIRED'] as const;
  for (const locale of ['en', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'fr', 'de']) {
    for (const state of states) {
      const label = quotaStateLabel(state, locale);
      assert.ok(label && label !== state, `${locale} ${state}`);
    }
  }
  // An active profile can carry an expired plan: the two must not read the same.
  assert.equal(quotaStateLabel('EXPIRED', 'zh-Hans'), '已过期');
  assert.equal(quotaStateLabel('ACTIVE', 'zh-Hans'), '使用中');
  assert.equal(quotaStateLabel('ACTIVE', 'ja'), '使用中');
  assert.equal(quotaStateLabel('NOT_ACTIVATED', 'en'), 'Not activated');
});
