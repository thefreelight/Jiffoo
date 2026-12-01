import { GlobalNotFound } from '@/components/global-not-found';
import { PRIVATE_PAGE_METADATA } from '@/lib/seo/indexing';

// URLs that match no route. Next's built-in default is English-only.
// The root layout tells every page it may be indexed; a page that does not exist must not be.
export const metadata = PRIVATE_PAGE_METADATA;

export default function GlobalNotFoundPage() {
  return <GlobalNotFound />;
}
