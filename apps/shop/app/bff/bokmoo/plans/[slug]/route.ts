import { storefrontBrand } from 'storefront-build-brand';
import { deferredAvailability } from '@/lib/availability-boundary';
import { ShopAvailability } from '@/lib/availability';
import { productBySlug, readStoreContext } from '@/lib/catalog';
import { isShopLocale } from '@/lib/locale';
import { fixtureSlugPrefix, planFacts } from '@/brands/bokmoo/lib/plans';

function reply(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
}

function notFound() {
  return reply({ success: false, error: { code: 'NOT_FOUND' } }, 404);
}

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const locales = new URL(request.url).searchParams.getAll('locale');
  const [locale] = locales;
  if (storefrontBrand.id !== 'bokmoo' || slug.length > 160 || !slug.startsWith(fixtureSlugPrefix)
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)
    || locales.length !== 1 || !isShopLocale(locale)) return notFound();

  try {
    return await deferredAvailability(async () => {
      const { supportedLocales } = await readStoreContext();
      if (!supportedLocales.includes(locale)) return notFound();
      const product = await productBySlug(locale, slug);
      if (product?.slug !== slug || product.variants?.length !== 1) return notFound();
      const facts = planFacts(product.variants[0]);
      if (!facts) return notFound();
      const { destinations, gb, validityDays } = facts;
      return reply({ success: true, data: { destinations, gb, validityDays } });
    });
  } catch (error) {
    if (error instanceof ShopAvailability) {
      return reply({ success: false, error: { code: error.code, details: { retryAt: error.retryAt } } },
        error.status, { 'Retry-After': String(error.retryAfter()) });
    }
    return reply({ success: false, error: { code: 'BOKMOO_PLAN_UNAVAILABLE' } }, 502);
  }
}
