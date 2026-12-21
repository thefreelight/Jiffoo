/**
 * A private or utility route: never offered to a search index; its links stay followable.
 * A layout, so the directive applies whether the page is a server or a client component.
 */
import { PRIVATE_PAGE_METADATA } from '@/lib/seo/indexing';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ACCESS_COOKIE, PURCHASE_ORIGIN_COOKIE, REFRESH_COOKIE, purchaseOriginId } from '@/lib/auth-contract';
import { CoreCheckoutIntent } from './core-intent';

export const metadata = PRIVATE_PAGE_METADATA;

export default async function PrivateRouteLayout({ children, params }: {
  children: React.ReactNode; params: Promise<{ locale: string }>;
}) {
  if (process.env.JIFFOO_DEPLOYMENT === 'self-hosted') {
    const session = await cookies();
    if (!session.has(ACCESS_COOKIE) && !session.has(REFRESH_COOKIE)) {
      const { locale } = await params;
      redirect(`/${locale}/auth/login?next=${encodeURIComponent(`/${locale}/checkout`)}`);
    }
    return <CoreCheckoutIntent id={purchaseOriginId(session.get(PURCHASE_ORIGIN_COOKIE)?.value)}>{children}</CoreCheckoutIntent>;
  }
  return children;
}
