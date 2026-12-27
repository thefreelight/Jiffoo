import { expect, it } from 'vitest';
import { installedSummary } from '@/lib/plugins/installed-count';

it('distinguishes loading, zero and the full paginated total', () => {
  expect(installedSummary().total).toBeUndefined();
  expect(installedSummary({ items: [], total: 0 }).total).toBe(0);
  expect(installedSummary({ items: [{slug: 'one'}], total: 26 }).total).toBe(26);
});
it('counts disabled installations but excludes removed and out-of-plan plugins', () => {
  const items = [{slug:'one', enabled:false},{slug:'two', enabled:true},{slug:'three',deletedAt:'2026-12-27'},{slug:'four',uninstalled:true}];
  expect(installedSummary({items,total:4}).total).toBe(2);
  expect(installedSummary({items,total:4},['one','three'])).toEqual({items:[items[0]],total:1});
  expect(installedSummary({items,total:4},[]).total).toBe(0);
});
