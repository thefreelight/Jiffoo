import { notFound } from 'next/navigation';
import { storefrontBrand } from 'storefront-build-brand';
import { requireLocale } from '@/lib/catalog';
import { resolveBrandPage } from '@/lib/brand-pages';

export default async function BrandContentPage({ params }: {
  params: Promise<{ locale: string; brandPath: string[] }>;
}) {
  const { locale: requestedLocale, brandPath } = await params;
  const renderContent = resolveBrandPage(storefrontBrand.ContentPages, brandPath);
  if (!renderContent) notFound();
  const { locale } = await requireLocale(requestedLocale);
  return <main>{renderContent({ locale })}</main>;
}
