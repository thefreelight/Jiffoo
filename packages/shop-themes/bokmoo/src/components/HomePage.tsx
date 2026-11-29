import React from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  Download,
  Globe,
  Layers,
  Search,
  Zap,
} from 'lucide-react';
import type { HomePageProps } from 'shared/src/types/theme';
import { PromoFilm } from './PromoFilm';
import { HardwareSection } from './HardwareSection';
import { goToHardware, useHardwareHash } from '../lib/hardware';
import { HomeStage } from './HomeStage';
import { PhoneCardPage } from './PhoneCardPage';
import { isExternalHref, pickCopy, resolveBokmooSiteConfig } from '../site';

function AppleIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden="true">
      <path d="M17.05 20.28c-.98.95-2.05.8-3.08.35-1.09-.46-2.09-.48-3.24 0-1.44.62-2.2.44-3.06-.35C2.79 15.25 3.51 7.59 9.05 7.31c1.35.07 2.29.74 3.08.8 1.18-.24 2.31-.93 3.57-.84 1.51.12 2.65.72 3.4 1.8-3.12 1.87-2.38 5.98.48 7.13-.57 1.5-1.31 2.99-2.54 4.09l.01-.01zM12.03 7.25c-.15-2.23 1.66-4.07 3.74-4.25.29 2.58-2.34 4.5-3.74 4.25z" />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="h-5 w-5" aria-hidden="true">
      <path d="M3.61 1.81L13.79 12 3.61 22.19a1.5 1.5 0 01-.44-1.06V2.87c0-.41.16-.78.44-1.06zm11.6 11.6l2.52 2.52-9.72 5.47 7.2-7.99zm4.99-4.11c.36.34.58.81.58 1.34v2.72c0 .53-.22 1-.58 1.34l-2.88 2.88-2.76-2.76 2.76-2.77-2.76-2.76 2.76-2.76 2.88 2.77zm-12.19-8.8l9.72 5.46-2.52 2.52-7.2-7.98z" />
    </svg>
  );
}

const HAIRLINE = 'border-[color:rgba(255,255,255,0.08)]';

export const HomePage = React.memo(function HomePage({ locale, config, onNavigate, onAddToCart }: HomePageProps) {
  useHardwareHash();
  const site = resolveBokmooSiteConfig(config, locale);
  const t = (copy: { en: string; hans: string; hant: string; ja?: string; ko?: string; fr?: string; de?: string }) => pickCopy(locale, copy);

  const openHref = React.useCallback(
    (href: string) => {
      if (isExternalHref(href)) {
        window.open(href, '_blank', 'noopener,noreferrer');
        return;
      }
      onNavigate?.(href);
    },
    [onNavigate]
  );

  const [searchValue, setSearchValue] = React.useState('');
  const submitSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Destination search hands off to the eSIM mall (esim.bokmoo.com) where the
    // visitor picks a plan; the mall search page filters its catalog client-side
    // on ?q=. The mall instance currently serves en/zh-Hans/zh-Hant only, so
    // other storefront locales fall back to the English mall.
    const mallLocale = locale === 'zh-Hans' || locale === 'zh-Hant' ? locale : 'en';
    const mallSearchUrl = `https://esim.bokmoo.com/${mallLocale}/search`;
    const value = searchValue.trim();
    window.location.assign(value ? `${mallSearchUrl}?q=${encodeURIComponent(value)}` : mallSearchUrl);
  };


  return (
    <div className="min-h-screen bg-[#0d0d0d] text-[var(--bokmoo-ink)]">
      {/* Hero */}
      <section className="relative overflow-hidden">
        <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_72%_30%,rgba(212,175,55,0.1),transparent_58%)]" />
        <div aria-hidden="true" className="absolute top-0 h-px w-full bg-[rgba(255,255,255,0.08)]" />
        <div className="relative mx-auto grid max-w-6xl grid-cols-1 items-center gap-12 px-6 pt-16 pb-20 lg:grid-cols-12 lg:gap-8 lg:py-24">
          <div className="space-y-6 text-left lg:col-span-6">
            <h1 className="text-4xl font-light leading-[1.15] tracking-tight text-white sm:text-5xl lg:text-6xl">
              {t({ en: 'One Card,', hans: '一张卡，', hant: '一張卡，', ja: '一枚のカードで、', ko: '하나의 카드,', fr: 'Une carte,', de: 'Eine Karte,' })}
              <br />
              <span className="font-normal">{t({ en: 'One World.', hans: '连世界。', hant: '連世界。', ja: '世界をつなぐ。', ko: '하나의 세계.', fr: 'Un monde.', de: 'Eine Welt.' })}</span>
            </h1>
            <p className="max-w-md text-base font-light leading-relaxed text-[var(--bokmoo-copy)] sm:text-lg">
              {t({
                en: 'Physical SIM and eSIM for borderless, reliable mobile connectivity.',
                hans: '实体 SIM 与 eSIM，带来无边界、可靠的移动连接。',
                hant: '實體 SIM 與 eSIM，帶來無邊界、可靠的行動連線。',
                ja: '国境を越えた、信頼性の高いモバイル接続のための物理SIMとeSIM。',
                ko: '국경 없이 신뢰할 수 있는 모바일 연결을 위한 물리 SIM과 eSIM.',
                fr: 'SIM physique et eSIM pour une connectivité mobile fiable et sans frontières.',
                de: 'Physische SIM und eSIM für grenzenlose, zuverlässige mobile Konnektivität.',
              })}
            </p>
            <div className="pt-2">
              <button
                onClick={() => goToHardware(onNavigate)}
                className="inline-flex items-center gap-3 rounded-full bg-[#E5C365] px-6 py-3.5 text-sm font-semibold text-[#111113] shadow-[0_2px_20px_rgba(229,195,101,0.25)] transition-all duration-200 hover:gap-4 hover:bg-[#F3D482]"
                type="button"
              >
                <span>{t({ en: 'Get BOKMOO', hans: '获取 BOKMOO', hant: '獲取 BOKMOO', ja: 'BOKMOOを入手', ko: 'BOKMOO 받기', fr: 'Obtenir BOKMOO', de: 'BOKMOO holen' })}</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Hero Visual Column: the card standing on its podium */}
          <div className="relative flex flex-col items-center justify-center select-none lg:col-span-6">
            <HomeStage locale={locale} />
          </div>
        </div>
      </section>

      {/* The brand film: between the hero and the app section it is the film of */}
      <PromoFilm locale={locale} config={config} />

      {/* App */}
      <section
        className="mx-auto grid max-w-6xl grid-cols-1 items-center gap-12 px-6 py-16 lg:grid-cols-12 lg:gap-8 lg:py-20"
        id="products"
      >
        {/* Phone App Mockup (Left) */}
        <div className="order-2 flex justify-center lg:order-1 lg:col-span-6" data-purpose="app-phone-mockup">
          <PhoneCardPage locale={locale} />
        </div>
          {/* App Description & CTA (Right) */}
          <div className="order-1 space-y-6 text-left lg:order-2 lg:col-span-6">
            <h2 className="text-3xl font-light leading-tight tracking-tight text-white sm:text-4xl">
              {t({
                en: 'Manage Your Connectivity with the BOKMOO App',
                hans: '用 BOKMOO App 管理你的连接',
                hant: '用 BOKMOO App 管理你的連線',
                ja: 'BOKMOO アプリで接続を管理',
                ko: 'BOKMOO 앱으로 연결을 관리하세요',
                fr: 'Gérez votre connectivité avec l’application BOKMOO',
                de: 'Verwalten Sie Ihre Konnektivität mit der BOKMOO App',
              })}
            </h2>
            <p className="text-sm font-light leading-relaxed text-neutral-400 sm:text-base">
              {t({
                en: 'Switch profiles instantly, monitor data usage in real-time, and purchase destination packages directly inside the official BOKMOO application. Designed for effortless international control.',
                hans: '在官方 BOKMOO App 内即时切换配置、实时监控流量，并直接购买目的地套餐，为轻松掌控全球连接而设计。',
                hant: '在官方 BOKMOO App 內即時切換設定檔、即時監控流量，並直接購買目的地套餐，為輕鬆掌控全球連線而設計。',
                ja: '公式 BOKMOO アプリでプロファイルを即座に切り替え、データ使用量をリアルタイムで監視し、目的地パッケージを直接購入できます。世界中を簡単に管理するために設計されています。',
                ko: '공식 BOKMOO 앱에서 프로필을 즉시 전환하고, 데이터 사용량을 실시간으로 모니터링하고, 목적지 패키지를 직접 구매하세요. 손쉬운 글로벌 관리를 위해 설계되었습니다.',
                fr: 'Changez de profil instantanément, suivez votre consommation en temps réel et achetez des forfaits de destination directement dans l’application officielle BOKMOO. Conçu pour un contrôle international sans effort.',
                de: 'Profile sofort wechseln, Datennutzung in Echtzeit überwachen und Zielpakete direkt in der offiziellen BOKMOO App kaufen. Für mühelose internationale Kontrolle entwickelt.',
              })}
            </p>
            <div className="flex flex-wrap items-center gap-4 pt-2">
              {[
                { icon: <AppleIcon />, label: 'App Store', href: '#ios' },
                { icon: <PlayIcon />, label: 'Google Play', href: '#android' },
                {
                  icon: (
                    <svg className="h-4 w-4 fill-none stroke-current stroke-2" viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  ),
                  label: 'Direct APK',
                  href: '#download-apk',
                },
              ].map((store) => (
                <a
                  className="inline-flex items-center gap-2 rounded-full border border-neutral-700 px-5 py-2.5 text-sm font-medium text-neutral-200 transition-colors hover:border-[#E5C365] hover:text-white"
                  href={store.href}
                  key={store.label}
                  onClick={(event) => {
                    event.preventDefault();
                    openHref('/download/app');
                  }}
                >
                  {store.icon}
                  <span>{store.label}</span>
                </a>
              ))}
            </div>
          </div>
      </section>

      {/* The two cards, offered here: "Get BOKMOO" brings this section into view */}
      <HardwareSection config={config} locale={locale} onAddToCart={onAddToCart} onNavigate={onNavigate} />

      {/* Feature strip */}
      <section className="mx-auto border-t border-neutral-800/60 px-6 py-12" data-purpose="features-summary">
        <div className="grid grid-cols-1 divide-y divide-neutral-800/80 gap-8 md:grid-cols-3 md:gap-6 md:divide-y-0 md:divide-x">
          {[
            {
              icon: (
                <svg className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M13 10V3L4 14h7v7l9-11h-7z" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ),
              title: { en: 'Fast Activation', hans: '极速激活', hant: '極速激活', ja: '迅速なアクティベーション', ko: '빠른 활성화', fr: 'Activation rapide', de: 'Schnelle Aktivierung' },
              copy: { en: 'Get online in minutes', hans: '几分钟即可上网', hant: '幾分鐘即可上網', ja: '数分でオンラインに', ko: '몇 분 만에 온라인', fr: 'En ligne en quelques minutes', de: 'In Minuten online' },
            },
            {
              icon: (
                <svg className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="2" x2="22" y1="12" y2="12" />
                  <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
                </svg>
              ),
              title: { en: 'Global Coverage', hans: '全球覆盖', hant: '全球覆蓋', ja: 'グローバルカバレッジ', ko: '글로벌 커버리지', fr: 'Couverture mondiale', de: 'Globale Abdeckung' },
              copy: { en: 'Stay connected abroad', hans: '海外保持在线', hant: '海外保持在線', ja: '海外でも接続を維持', ko: '해외에서도 연결 유지', fr: 'Restez connecté à l’étranger', de: 'Im Ausland verbunden bleiben' },
            },
            {
              icon: (
                <svg className="h-8 w-8" fill="none" stroke="currentColor" strokeWidth="1.5" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ),
              title: { en: 'Flexible Options', hans: '灵活选择', hant: '靈活選擇', ja: '柔軟な選択肢', ko: '유연한 옵션', fr: 'Options flexibles', de: 'Flexible Optionen' },
              copy: { en: 'SIM and eSIM, your choice', hans: 'SIM 与 eSIM，随你选择', hant: 'SIM 與 eSIM，隨你選擇', ja: 'SIMとeSIM、選べる', ko: 'SIM과 eSIM, 선택은 자유', fr: 'SIM et eSIM, à vous de choisir', de: 'SIM und eSIM, Ihre Wahl' },
            },
          ].map((feature) => (
            <div className="flex items-start gap-4 pt-4 md:pt-0 md:px-4 first:pl-0" key={feature.title.en}>
              <div className="mt-1 shrink-0 text-[#E5C365]">{feature.icon}</div>
              <div>
                <h3 className="text-base font-medium text-white">{t(feature.title)}</h3>
                <p className="mt-1 text-sm text-neutral-400">{t(feature.copy)}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Destinations */}
      <section className="mx-auto max-w-4xl px-6 py-16 text-center" data-purpose="destination-search">
        <h2 className="text-3xl font-light tracking-tight text-white sm:text-4xl">
          {t({ en: 'Find Your Destination', hans: '找到你的目的地', hant: '找到你的目的地', ja: '目的地を探す', ko: '목적지 찾기', fr: 'Trouvez votre destination', de: 'Finden Sie Ihr Reiseziel' })}
        </h2>
        <p className="mt-2 mb-8 text-sm text-neutral-400 sm:text-base">
          {t({
            en: 'Search for a country or region to explore connectivity options.',
            hans: '搜索国家或地区，探索可用的连接方案。',
            hant: '搜索國家或地區，探索可用的連線方案。',
            ja: '国または地域を検索して、接続オプションをご確認ください。',
            ko: '국가 또는 지역을 검색하여 연결 옵션을 확인하세요.',
            fr: 'Recherchez un pays ou une région pour découvrir les options de connectivité.',
            de: 'Suchen Sie nach einem Land oder einer Region, um Konnektivitätsoptionen zu entdecken.',
          })}
        </p>
        <form className="relative mx-auto max-w-xl" onSubmit={submitSearch}>
          <div className="flex items-center rounded-full border border-neutral-700/80 bg-[#1d1d21] py-1.5 pl-5 pr-2 shadow-lg transition-colors focus-within:border-[#E5C365]">
            <svg className="mr-3 h-5 w-5 shrink-0 text-neutral-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
            </svg>
            <input
              aria-label={t({ en: 'Search a country or region', hans: '搜索国家或地区', hant: '搜尋國家或地區', ja: '国または地域を検索', ko: '국가 또는 지역 검색', fr: 'Rechercher un pays ou une région', de: 'Land oder Region suchen' })}
              className="w-full border-none bg-transparent py-2 text-sm text-neutral-200 placeholder-neutral-500 focus:ring-0"
              onChange={(event) => setSearchValue(event.target.value)}
              placeholder={t({ en: 'Search a country or region', hans: '搜索国家或地区', hant: '搜尋國家或地區', ja: '国または地域を検索', ko: '국가 또는 지역 검색', fr: 'Rechercher un pays ou une région', de: 'Land oder Region suchen' })}
              type="text"
              value={searchValue}
            />
            <button
              aria-label={t({ en: 'Search', hans: '搜索', hant: '搜索', ja: '検索', ko: '검색', fr: 'Rechercher', de: 'Suchen' })}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#E5C365] text-black transition-transform active:scale-95 hover:bg-[#F3D482]"
              type="submit"
            >
              <svg className="h-4 w-4 stroke-[2.5]" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M14 5l7 7m0 0l-7 7m7-7H3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </div>
        </form>
      </section>

      {/* How it works */}
      <section className="mx-auto border-t border-neutral-800/60 px-6 py-16" data-purpose="three-steps" id="how-it-works">
        <h2 className="mb-12 text-center text-3xl font-light tracking-tight text-white sm:text-4xl">
          {t({ en: 'Get Connected in 3 Steps', hans: '三步完成连接', hant: '三步完成連線', ja: '3 ステップで接続', ko: '3단계로 연결하기', fr: 'Connectez-vous en 3 étapes', de: 'In 3 Schritten verbunden' })}
        </h2>
        <div className="relative grid grid-cols-1 items-start gap-8 md:grid-cols-3">
          {[
            {
              step: '1',
              title: { en: 'Get BOKMOO', hans: '获取 BOKMOO', hant: '獲取 BOKMOO', ja: 'BOKMOOを入手', ko: 'BOKMOO 받기', fr: 'Obtenir BOKMOO', de: 'BOKMOO holen' },
              copy: { en: 'Use the physical SIM or eSIM.', hans: '使用实体 SIM 或 eSIM。', hant: '使用實體 SIM 或 eSIM。', ja: '物理SIMまたはeSIMをご利用ください。', ko: '물리 SIM 또는 eSIM을 사용하세요.', fr: 'Utilisez la SIM physique ou l’eSIM.', de: 'Nutzen Sie die physische SIM oder eSIM.' },
            },
            {
              step: '2',
              title: { en: 'Add & Activate', hans: '添加并激活', hant: '添加並激活', ja: '追加と有効化', ko: '추가 및 활성화', fr: 'Ajouter et activer', de: 'Hinzufügen und aktivieren' },
              copy: { en: 'Set up in the BOKMOO app.', hans: '在 BOKMOO App 中完成设置。', hant: '在 BOKMOO App 中完成設定。', ja: 'BOKMOO アプリで設定します。', ko: 'BOKMOO 앱에서 설정하세요.', fr: 'Configurez-la dans l’application BOKMOO.', de: 'Richten Sie sie in der BOKMOO App ein.' },
            },
            {
              step: '3',
              title: { en: 'Stay Online', hans: '保持在线', hant: '保持在線', ja: '常にオンライン', ko: '온라인 유지', fr: 'Restez en ligne', de: 'Bleiben Sie online' },
              copy: { en: 'Enjoy reliable connectivity around the world.', hans: '在全球享受可靠的连接。', hant: '在全球享受可靠的連線。', ja: '世界中で信頼性の高い接続をお楽しみください。', ko: '전 세계 어디서나 신뢰할 수 있는 연결을 즐기세요.', fr: 'Profitez d’une connectivité fiable partout dans le monde.', de: 'Genießen Sie zuverlässige Konnektivität weltweit.' },
            },
          ].map((step, index) => (
            <div className="flex items-start gap-4" key={step.step}>
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#E5C365]/60 text-sm font-medium text-[#E5C365]">
                {step.step}
              </div>
              <div>
                <h3 className="text-base font-semibold text-white">{t(step.title)}</h3>
                <p className="mt-1 text-xs text-neutral-400 sm:text-sm">{t(step.copy)}</p>
              </div>
              {index < 2 ? (
                <div aria-hidden="true" className="ml-auto hidden pt-2 text-neutral-600 md:flex">
                  <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path d="M14 5l7 7m0 0l-7 7m7-7H3" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.5" />
                  </svg>
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </section>

      {/* FAQ */}
      <section className="mx-auto border-t border-neutral-800/60 px-6 py-16" data-purpose="faq-section" id="support">
        <div className="mb-8 flex items-center justify-between">
          <h2 className="text-2xl font-light tracking-tight text-white sm:text-3xl">
            {t({ en: 'FAQ', hans: '常见问题', hant: '常見問題', ja: 'よくある質問', ko: '자주 묻는 질문', fr: 'FAQ', de: 'Häufige Fragen' })}
          </h2>
          <button
            className="inline-flex items-center gap-1.5 text-xs text-[#E5C365] hover:underline sm:text-sm"
            onClick={() => openHref('/help')}
            type="button"
          >
            <span>{t({ en: 'View All Questions', hans: '查看全部问题', hant: '查看全部問題', ja: 'すべての質問を見る', ko: '모든 질문 보기', fr: 'Voir toutes les questions', de: 'Alle Fragen ansehen' })}</span>
            <svg className="h-3.5 w-3.5 stroke-2" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M14 5l7 7m0 0l-7 7m7-7H3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
        <div className="divide-y divide-neutral-800 border-y border-neutral-800">
          {[
            {
              q: { en: 'What is BOKMOO?', hans: 'BOKMOO 是什么？', hant: 'BOKMOO 是什麼？', ja: 'BOKMOOとは？', ko: 'BOKMOO란 무엇인가요?', fr: 'Qu’est-ce que BOKMOO ?', de: 'Was ist BOKMOO?' },
              a: {
                en: 'BOKMOO is a premier global connectivity solution offering physical SIM cards and instant digital eSIM profiles designed to keep travelers and global professionals smoothly connected across hundreds of worldwide destinations without expensive roaming fees.',
                hans: 'BOKMOO 是全球领先的连接解决方案：实体 SIM 卡与即时数字 eSIM 配置文件，让旅行者与全球专业人士在数百个目的地之间顺畅保持连接，无需支付昂贵的漫游费。',
                hant: 'BOKMOO 是全球領先的連線解決方案：實體 SIM 卡與即時數位 eSIM 設定檔，讓旅行者與全球專業人士在數百個目的地之間順暢保持連線，無需支付昂貴的漫遊費。',
                ja: 'BOKMOOは、物理SIMカードとインスタントデジタルeSIMプロファイルを提供するグローバルコネクティビティソリューションです。旅行者やグローバルに活動する専門家が、高額なローミング料金なしで世界中の数百の目的地でスムーズに接続できます。',
                ko: 'BOKMOO는 물리 SIM 카드와 즉시 디지털 eSIM 프로필을 제공하는 글로벌 연결 솔루션입니다. 여행자와 글로벌 전문가가 비싼 로밍 요금 없이 전 세계 수백 개 목적지에서 원활하게 연결되도록 설계되었습니다.',
                fr: 'BOKMOO est une solution mondiale de connectivité offrant des cartes SIM physiques et des profils eSIM numériques instantanés, conçue pour garder les voyageurs et les professionnels connectés dans des centaines de destinations sans frais d’itinérance coûteux.',
                de: 'BOKMOO ist eine globale Konnektivitätslösung mit physischen SIM-Karten und sofortigen digitalen eSIM-Profilen, damit Reisende und Fachleute in Hunderten von Reisezielen ohne teure Roaminggebühren verbunden bleiben.',
              },
            },
            {
              q: { en: "What's the difference between the physical SIM and eSIM?", hans: '实体 SIM 和 eSIM 有什么区别？', hant: '實體 SIM 和 eSIM 有什麼區別？', ja: '物理SIMとeSIMの違いは？', ko: '물리 SIM과 eSIM의 차이점은 무엇인가요?', fr: 'Quelle est la différence entre la SIM physique et l’eSIM ?', de: 'Was ist der Unterschied zwischen der physischen SIM und der eSIM?' },
              a: {
                en: 'Our physical SIM is delivered directly to your door and works seamlessly with all unlocked mobile phones and mobile Wi-Fi routers. The eSIM is completely digital and can be instantly downloaded, scanned, and activated on modern eSIM-compatible devices via our mobile application.',
                hans: '实体 SIM 卡直送到家，兼容所有无锁手机与随身 Wi-Fi；eSIM 完全数字化，可通过移动 App 即时下载、扫码并激活于支持 eSIM 的现代设备。',
                hant: '實體 SIM 卡直送到家，相容所有無鎖手機與行動 Wi-Fi；eSIM 完全數位化，可透過行動 App 即時下載、掃描並啟用於支援 eSIM 的現代裝置。',
                ja: '物理SIMはご自宅までお届けし、ロック解除済みのすべての携帯電話で利用できます。eSIMは完全にデジタルで、モバイルアプリから即座にダウンロード・スキャン・有効化できます。',
                ko: '물리 SIM은 집까지 배송되며 모든 잠금 해제된 휴대폰에서 사용할 수 있습니다. eSIM은 완전히 디지털이며 모바일 앱을 통해 즉시 다운로드, 스캔, 활성화할 수 있습니다.',
                fr: 'Notre SIM physique est livrée chez vous et fonctionne avec tous les téléphones débloqués. L’eSIM est entièrement numérique et peut être téléchargée, scannée et activée instantanément via notre application.',
                de: 'Unsere physische SIM wird Ihnen nach Hause geliefert und funktioniert mit allen entsperrten Handys. Die eSIM ist vollständig digital und lässt sich sofort über unsere App herunterladen, scannen und aktivieren.',
              },
            },
            {
              q: { en: 'Where can I use BOKMOO?', hans: 'BOKMOO 可以在哪些地方使用？', hant: 'BOKMOO 可以在哪些地方使用？', ja: 'BOKMOOはどこで使えますか？', ko: 'BOKMOO는 어디에서 사용할 수 있나요?', fr: 'Où puis-je utiliser BOKMOO ?', de: 'Wo kann ich BOKMOO nutzen?' },
              a: {
                en: 'BOKMOO operates in over 190+ countries and territories worldwide, collaborating with top-tier telecommunications carriers to ensure high-speed 4G LTE and 5G connectivity wherever your journeys take you.',
                hans: 'BOKMOO 覆盖全球 190+ 个国家和地区，与顶级运营商合作，无论旅程走到哪里都确保高速 4G LTE 与 5G 连接。',
                hant: 'BOKMOO 覆蓋全球 190+ 個國家和地區，與頂級電信運營商合作，無論旅程走到哪裡都確保高速 4G LTE 與 5G 連線。',
                ja: 'BOKMOOは世界中の190以上の国と地域で利用でき、トップクラスの通信キャリアと提携し、旅のどこでも高速な4G LTEおよび5G接続を保証します。',
                ko: 'BOKMOO는 전 세계 190개 이상의 국가와 지역에서 사용 가능하며, 최상위 통신사와 협력하여 어디를 가든 고속 4G LTE 및 5G 연결을 보장합니다.',
                fr: 'BOKMOO est disponible dans plus de 190 pays et territoires, en partenariat avec des opérateurs de premier plan pour une connectivité 4G LTE et 5G haut débit où que vous alliez.',
                de: 'BOKMOO ist in über 190 Ländern und Regionen weltweit verfügbar und arbeitet mit Top-Netzbetreibern zusammen, um überall schnelles 4G LTE und 5G zu gewährleisten.',
              },
            },
          ].map((item) => (
            <details className="group py-5 transition-colors" key={item.q.en}>
              <summary className="flex cursor-pointer list-none items-center justify-between text-neutral-200 transition-colors group-hover:text-white">
                <span className="text-sm font-medium sm:text-base">{t(item.q)}</span>
                <span className="faq-icon text-neutral-400 transition-transform duration-200">
                  <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M12 4v16m8-8H4" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" />
                  </svg>
                </span>
              </summary>
              <p className="mt-3 text-sm font-light leading-relaxed text-neutral-400">{t(item.a)}</p>
            </details>
          ))}
        </div>
      </section>
    </div>
  );
});
