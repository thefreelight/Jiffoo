import Link from 'next/link';
import type { BrandHomeProps } from '@/lib/storefront-brand';
import { localePath } from '@/lib/locale';
import { formatPrice } from '@/lib/price';
import { pickCopy } from '../site';
import { CardOnPlinth } from './CardArt';

export function hardwareKind(slug: string): 'bluetooth' | 'plug-in' | null {
  if (slug === 'bokmoo-ble-v1') return 'bluetooth';
  if (slug === 'bokmoo-card-v1') return 'plug-in';
  return null;
}

export function HardwareSection({ locale, currency, products }: BrandHomeProps) {
  const cards = products.flatMap((product) => {
    const kind = hardwareKind(product.slug);
    return kind ? [{ ...product, kind }] : [];
  });
  if (cards.length === 0) return null;

  return (
    <section id="hardware" className="bokmoo-hardware" data-purpose="hardware">
      <div className="bokmoo-hardware-head">
        <span className="bokmoo-section-kicker">HARDWARE &amp; DEVICES</span>
        <h2 className="bokmoo-hardware-title">
          {pickCopy(locale, { en: 'Choose Your BOKMOO Hardware', hans: '选择你的 BOKMOO 硬件', hant: '選擇你的 BOKMOO 硬體' })}
        </h2>
      </div>
      <div className="bokmoo-hardware-grid" data-purpose="hardware-cards">
        {cards.map(({ slug, name, price, kind }) => (
          <article className="bokmoo-hardware-card" data-kind={kind} key={slug}>
            <div className="bokmoo-hardware-stage" aria-hidden="true"><CardOnPlinth className="bokmoo-hardware-plinth" kind={kind} /></div>
            <div className="bokmoo-hardware-body">
              <h3 className="bokmoo-hardware-name">{name}</h3>
              <div className="bokmoo-hardware-buy">
                <span className="bokmoo-hardware-price">{formatPrice(price, locale, currency)}</span>
                <Link className="bokmoo-hardware-order" data-variant={kind === 'bluetooth' ? 'primary' : 'secondary'}
                  href={localePath(locale, '/products/' + encodeURIComponent(slug))}>
                  {pickCopy(locale, { en: 'View details', hans: '查看详情', hant: '查看詳情' })}
                </Link>
              </div>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
