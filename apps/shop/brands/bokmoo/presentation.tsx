import type { ReactNode } from 'react';
import type { StorefrontPageProps } from '@/lib/storefront-page';
import { pickCopy } from './site';
import { CatalogView } from './components/CatalogView';
import { HardwareFacts } from './components/HardwareFacts';
import { LocalPlanDetail } from './components/LocalPlanDetail';
import { fixtureSlugPrefix } from './lib/plans';

function Panel({ children }: { children: ReactNode }) {
  return <div className="bm-core-panel">{children}</div>;
}

function AuthPresentation({ page }: { page: Extract<StorefrontPageProps, { kind: 'auth' }> }) {
  const { mode, locale, primary } = page;
  const headline = mode === 'login'
    ? { en: 'Sign in before your next border.', hans: '下一段旅程出发前，先登录。', hant: '下一段旅程出發前，先登入。' }
    : mode === 'register'
      ? { en: 'Create your BOKMOO account.', hans: '创建你的 BOKMOO 账户。', hant: '建立你的 BOKMOO 帳戶。' }
      : { en: 'Secure account access', hans: '安全登录', hant: '安全登入' };
  return <div className="bm-auth-layout">
    <section className="bm-auth-hero">
      <p className="bokmoo-section-kicker">BOKMOO</p>
      <p className="bm-auth-headline">{pickCopy(locale, headline)}</p>
      <p>{pickCopy(locale, { en: 'Track purchases and manage your account.', hans: '查看购买记录并管理账户。', hant: '查看購買記錄並管理帳戶。' })}</p>
    </section>
    <Panel>{primary}</Panel>
  </div>;
}

function Regions({ primary, secondary, checkout = false }: { primary: ReactNode; secondary?: ReactNode; checkout?: boolean }) {
  return <div className={checkout ? 'bm-page-regions bm-checkout-regions' : 'bm-page-regions'}>
    <Panel>{primary}</Panel>
    {secondary != null && <div className="bm-page-secondary"><Panel>{checkout ? <aside>{secondary}</aside> : secondary}</Panel></div>}
  </div>;
}

function PageContent({ page }: { page: StorefrontPageProps }) {
  switch (page.kind) {
    case 'auth':
      return <AuthPresentation page={page} />;
    case 'account':
    case 'orders':
      return <div className="bm-account-layout">
        <div className="bm-account-navigation"><Panel>{page.navigation}</Panel></div>
        <div><h1 className="bm-page-title">{page.title}</h1><Panel>{page.kind === 'orders' && page.filters}{page.primary}</Panel></div>
      </div>;
    case 'catalog':
      return <>{(page.heading || page.navigation || page.controls) && <div className="bm-catalog-hero">
        {page.heading}{(page.navigation || page.controls) && <Panel>{page.navigation}{page.controls}</Panel>}
      </div>}
        <Panel>{page.hasResults ? <CatalogView locale={page.locale}>{page.primary}</CatalogView> : page.primary}</Panel></>;
    case 'product':
      return <><div className="bm-page-heading">{page.heading}</div>
        <Regions primary={page.primary} secondary={page.secondary} />
        <HardwareFacts locale={page.locale} slug={page.slug} />
        {page.slug.startsWith(fixtureSlugPrefix) && <LocalPlanDetail locale={page.locale} slug={page.slug} />}
        {page.footer && <Panel>{page.footer}</Panel>}</>;
    case 'order':
      return <><div className="bm-page-heading">{page.heading}</div>
        <Regions primary={page.primary} secondary={page.secondary} />{page.footer && <Panel>{page.footer}</Panel>}</>;
    case 'cart':
      return <><div className="bm-page-heading">{page.heading}</div>
        {page.secondary ? <Regions primary={page.primary} secondary={page.secondary} /> : <Panel>{page.primary}</Panel>}</>;
    case 'checkout':
      return <><h1 className="bm-page-title">{page.title}</h1><div className="bm-mobile-summary"><Panel>{page.mobileSummary}</Panel></div>
        <Regions primary={page.primary} secondary={page.secondary} checkout /></>;
    case 'result':
      return <div className="bm-result-layout"><Panel>{page.heading}{page.primary}{page.actions}</Panel></div>;
  }
}

export function renderBrandPage(page: StorefrontPageProps) {
  return <main data-brand-page={page.kind} className="bokmoo-brand bm-page">
    <div className="bm-page-content"><PageContent page={page} /></div>
  </main>;
}
