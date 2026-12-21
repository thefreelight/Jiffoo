import Image from 'next/image';
import Link from 'next/link';
import { Check, Star, Truck } from 'lucide-react';
import type { PageResult, ShopProductListItemDTO } from 'shared';
import { getCoreCategories, readCoreCatalog } from '@/lib/core-theme-catalog';
import { getServerStoreContext } from '@/lib/server-store-context';
import { coreThemeHref, coreThemeImage, type CoreThemeSection } from '@/lib/core-theme-layout';

const text = (value: unknown) => typeof value === 'string' ? value : '';
const records = (value: unknown) => Array.isArray(value)
  ? value.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item))
  : [];
const ids = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

function Photo({ source, alt }: { source: unknown; alt: unknown }) {
  const src = coreThemeImage(source);
  return src ? <Image src={src} alt={text(alt)} width={960} height={540} unoptimized className="h-auto w-full rounded-lg object-cover" /> : null;
}

function ProductCards({ items, locale, currency, columns = 4 }: {
  items: ShopProductListItemDTO[]; locale: string; currency: string; columns?: number;
}) {
  const columnsClass = ['md:grid-cols-1', 'md:grid-cols-2', 'md:grid-cols-3', 'md:grid-cols-4', 'md:grid-cols-5'];
  const money = new Intl.NumberFormat(locale, { style: 'currency', currency: /^[A-Z]{3}$/.test(currency) ? currency : 'USD' });
  return <ul className={`grid grid-cols-2 gap-4 ${columnsClass[columns - 1] ?? columnsClass[3]}`}>
    {items.map(product => <li key={product.id}><Link className="block rounded-lg border p-4" href={`/${locale}/products/${encodeURIComponent(product.id)}`}>
      <Photo source={product.images?.[0]} alt={product.name} /><h3>{product.name}</h3><p>{money.format(product.price)}</p>
    </Link></li>)}
  </ul>;
}

export async function CoreRelatedProducts({ locale, categorySlug, productId }: {
  locale: string; categorySlug: string; productId: string;
}) {
  try {
    const category = (await getCoreCategories(locale)).find(item => item.slug === categorySlug);
    if (!category) return null;
    const response = await readCoreCatalog<PageResult<ShopProductListItemDTO>>('/products', locale, { category: category.id, limit: '5', sortBy: 'createdAt', sortOrder: 'desc' });
    const items = response?.items.filter(item => item.id !== productId).slice(0, 4) ?? [];
    if (!items.length) return null;
    const title = locale === 'zh-Hans' ? '相关商品' : locale === 'zh-Hant' ? '相關商品' : 'Related products';
    const currency = (await getServerStoreContext())?.currency ?? 'USD';
    return <section data-core-related-products className="mx-auto max-w-7xl px-4 py-6" aria-label={title}>
      <h2 className="mb-3 text-2xl font-semibold">{title}</h2>
      <ProductCards items={items} locale={locale} currency={currency} />
    </section>;
  } catch (error) {
    console.error('[Core related products]', error);
    return null;
  }
}

async function CoreSection({ section, locale, currency }: { section: CoreThemeSection; locale: string; currency: string }) {
  const s = section.settings;
  const title = text(s.title);
  const href = coreThemeHref(locale, s.link);
  const heading = title && <h2 className="mb-3 text-2xl font-semibold">{title}</h2>;
  switch (section.type) {
    case 'announcement-bar':
      return <aside className="bg-[var(--shop-extras-announcement-bg)] px-4 py-2 text-center text-[var(--shop-extras-announcement-text)]">
        {href ? <Link href={href}>{text(s.text)}</Link> : text(s.text)}
      </aside>;
    case 'hero-banner':
    case 'image-with-text':
      return <div className={section.type === 'image-with-text' ? 'grid items-center gap-6 md:grid-cols-2' : 'space-y-4'}>
        <div className={s.position === 'right' ? 'md:order-2' : undefined}><Photo source={s.image} alt={s.alt} /></div>
        <div>{heading}<p className="whitespace-pre-wrap">{text(s.body)}</p>
          {href && <Link className="mt-4 inline-block underline" href={href}>{text(s.buttonLabel) || title}</Link>}
        </div>
      </div>;
    case 'image-carousel':
      return <div className="flex snap-x snap-mandatory gap-4 overflow-x-auto">
        {records(s.slides).map((slide, index) => {
          const link = coreThemeHref(locale, slide.link);
          const content = <><Photo source={slide.image} alt={slide.alt} /><span>{text(slide.title)}</span></>;
          return <div key={index} className="w-full shrink-0 snap-start">{link ? <Link href={link}>{content}</Link> : content}</div>;
        })}
      </div>;
    case 'text-block':
      return <>{heading}<p className="whitespace-pre-wrap">{text(s.body)}</p></>;
    case 'feature-list':
      return <ul className="grid gap-4 md:grid-cols-3">{records(s.items).map((item, index) => {
        const Icon = item.icon === 'star' ? Star : item.icon === 'truck' ? Truck : Check;
        return <li key={index} className="rounded-lg border p-5"><Icon aria-hidden="true" /><h3>{text(item.title)}</h3><p>{text(item.body)}</p></li>;
      })}</ul>;
    case 'category-list': {
      const selected = ids(s.categoryIds);
      const categories = await getCoreCategories(locale);
      const groups = selected.length ? selected.flatMap(id => categories.find(category => category.id === id) ?? []) : categories;
      return groups.length ? <>{heading}<ul className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {groups.map(category => <li key={category.id}><Link className="block rounded-lg border p-4" href={`/${locale}/products?category=${encodeURIComponent(category.id)}`}>{category.name}</Link></li>)}
      </ul></> : null;
    }
    case 'product-grid': {
      const limit = typeof s.count === 'number' ? Math.max(1, Math.min(48, Math.trunc(s.count))) : 12;
      const category = text(s.categoryId);
      if (s.source === 'category' && !category) return null;
      const items = s.source === 'manual'
        ? (await Promise.all([...new Set(ids(s.productIds))].slice(0, limit)
          .map(id => readCoreCatalog<ShopProductListItemDTO>(`/products/${encodeURIComponent(id)}`, locale)))).flatMap(product => product ?? [])
        : (await readCoreCatalog<PageResult<ShopProductListItemDTO>>('/products', locale, {
          limit: String(limit), sortBy: 'createdAt', sortOrder: 'desc', ...(s.source === 'category' ? { category } : {}),
        }))?.items ?? [];
      return items.length ? <>{heading}<ProductCards items={items} locale={locale} currency={currency} columns={Number(s.columns ?? 4)} /></> : null;
    }
  }
}

export async function CoreThemeSections({ sections, locale, currency }: {
  sections: CoreThemeSection[]; locale: string; currency?: string;
}) {
  const displayCurrency = currency ?? (sections.some(section => section.type === 'product-grid')
    ? (await getServerStoreContext())?.currency : undefined) ?? 'USD';
  const blocks = await Promise.all(sections.map(async section => {
    try {
      const content = await CoreSection({ section, locale, currency: displayCurrency });
      return content ? <section key={section.id} data-core-theme-section={section.type}>{content}</section> : null;
    } catch (error) {
      console.error('[Core theme section]', { id: section.id, error });
      return null;
    }
  }));
  return blocks.some(Boolean) ? <div className="mx-auto max-w-7xl space-y-8 px-4 py-6">{blocks}</div> : null;
}
