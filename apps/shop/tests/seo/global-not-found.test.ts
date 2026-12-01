import { describe, expect, it } from 'vitest';
import { metadata } from '@/app/not-found';
import { PRIVATE_PAGE_METADATA } from '@/lib/seo/indexing';

// The root layout tells every page it may be indexed (unless the whole storefront is noindex).
// A URL that matches no route renders app/not-found.tsx, outside the locale segment, and has
// to say for itself that it is not a page to keep — a 404 carrying "index" was seen live.
describe('the global not-found page', () => {
  it('tells search engines not to index it', () => {
    expect(metadata).toEqual(PRIVATE_PAGE_METADATA);
    expect(metadata.robots).toMatchObject({ index: false, follow: true });
  });
});
