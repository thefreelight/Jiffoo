/**
 * A private or utility route: never offered to a search index; its links stay followable.
 * A layout, so the directive applies whether the page is a server or a client component.
 */
import { PRIVATE_PAGE_METADATA } from '@/lib/seo/indexing';

export const metadata = PRIVATE_PAGE_METADATA;

export default function PrivateRouteLayout({ children }: { children: React.ReactNode }) {
  return children;
}
