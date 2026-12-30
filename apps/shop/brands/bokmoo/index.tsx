import './tokens.css';
import Link from 'next/link';
import Image from 'next/image';
import { localePath } from '@/lib/locale';
import { defineBrandPages } from '@/lib/brand-pages';
import type { BrandHomeProps, BrandLocaleProps, StorefrontBrand } from '@/lib/storefront-brand';
import { ContactPage } from './components/ContactPage';
import { CardOnPlinth } from './components/CardArt';
import { DownloadAppPage } from './components/DownloadAppPage';
import { HelpPage } from './components/HelpPage';
import { HardwareSection, hardwareKind } from './components/HardwareSection';
import { HomePage } from './components/HomePage';
import { LocalPlanCatalog } from './components/LocalPlanCatalog';
import { PrivacyPage } from './components/PrivacyPage';
import { TermsPage } from './components/TermsPage';
import { pickCopy } from './site';
import bokmooIcon from './assets/bokmoo-icon.png';

function HomeIntroduction(props: BrandHomeProps) {
  return <div className="bokmoo-brand"><HomePage locale={props.locale} hardware={<HardwareSection {...props} />} /></div>;
}

const links = [
  ['products', { en: 'Products', hans: '产品', hant: '產品' }],
  ['plans', { en: 'eSIM plans', hans: 'eSIM 套餐', hant: 'eSIM 套餐' }],
  ['help', { en: 'Support', hans: '支持', hant: '支援' }],
  ['contact', { en: 'Contact', hans: '联系', hant: '聯絡' }],
  ['download/app', { en: 'Download the app', hans: '下载 App', hant: '下載 App' }],
  ['terms', { en: 'Terms', hans: '条款', hant: '條款' }],
  ['privacy', { en: 'Privacy', hans: '隐私', hant: '隱私' }],
] as const;

function Navigation({ locale }: BrandLocaleProps) {
  return (
    <nav className="bokmoo-brand" aria-label="BOKMOO">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 md:px-8">
        <Link href={localePath(locale)} className="font-semibold tracking-widest text-[var(--bokmoo-gold)]">BOKMOO</Link>
        {links.slice(0, 5).map(([path, label]) => (
          <Link key={path} href={localePath(locale, '/' + path)} className="text-sm hover:text-[var(--bokmoo-gold)]">{pickCopy(locale, label)}</Link>
        ))}
      </div>
    </nav>
  );
}

function FooterContent({ locale }: BrandLocaleProps) {
  return (
    <section className="bokmoo-brand">
      <div className="bokmoo-footer-inner">
        <nav aria-label={pickCopy(locale, { en: 'BOKMOO information', hans: 'BOKMOO 信息', hant: 'BOKMOO 資訊' })}
          className="flex flex-wrap gap-x-6 gap-y-2">
          {links.map(([path, label]) => <Link key={path} href={localePath(locale, '/' + path)}>{pickCopy(locale, label)}</Link>)}
        </nav>
      </div>
    </section>
  );
}

function productArt({ slug }: { slug: string }) {
  const kind = hardwareKind(slug);
  return kind ? <div className="bokmoo-brand absolute inset-0 grid place-items-center" aria-hidden="true">
    <CardOnPlinth className="w-full" kind={kind} />
  </div> : null;
}

function BokmooMark() {
  return <Image src={bokmooIcon} width={32} height={32} alt="" unoptimized className="size-8 shrink-0 object-contain" />;
}

export const storefrontBrand: StorefrontBrand = {
  id: 'bokmoo',
  mark: BokmooMark,
  HomeIntroduction,
  Navigation,
  FooterContent,
  productArt,
  buyNowLabel: (locale) => pickCopy(locale, { en: 'Buy now', hans: '立即购买', hant: '立即購買' }),
  ContentPages: defineBrandPages([
    ['plans', ({ locale }) => <LocalPlanCatalog locale={locale} />],
    ['help', ({ locale }) => <div className="bokmoo-brand"><HelpPage locale={locale} /></div>],
    ['contact', ({ locale }) => <div className="bokmoo-brand"><ContactPage locale={locale} /></div>],
    ['download/app', ({ locale }) => <div className="bokmoo-brand"><DownloadAppPage locale={locale} /></div>],
    ['privacy', ({ locale }) => <div className="bokmoo-brand"><PrivacyPage locale={locale} /></div>],
    ['terms', ({ locale }) => <div className="bokmoo-brand"><TermsPage locale={locale} /></div>],
  ]),
};
