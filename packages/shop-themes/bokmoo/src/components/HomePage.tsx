import { Christmas } from './Christmas';
import React from 'react';
import type { HomePageProps } from 'shared/src/types/theme';
import { PromoFilmModal } from './PromoFilm';
import { HardwareSection } from './HardwareSection';
import { goToHardware, useHardwareHash } from '../lib/hardware';
import { HeroFloatingCard } from './CardArt';
import { HeroMistyBackdrop } from './HeroMistyBackdrop';
import { PhoneCardPage } from './PhoneCardPage';
import { isExternalHref, pickCopy } from '../site';

const APP_STORE_URL = 'https://apps.apple.com/app/id6791455265';
const GOOGLE_PLAY_URL = 'https://play.google.com/store/apps/details?id=com.bokmoo.app';
const DIRECT_APK_URL = 'https://bokmoo.com/extensions/downloads/bokmoo-0.0.12-vc20.apk';

const POPULAR_DESTINATIONS: Array<{
  code: string;
  query: string;
  label: { en: string; hans: string; hant: string; ja?: string; ko?: string; fr?: string; de?: string };
}> = [
  { code: 'JP', query: 'Japan', label: { en: 'Japan', hans: '日本', hant: '日本', ja: '日本', ko: '일본', fr: 'Japon', de: 'Japan' } },
  { code: 'KR', query: 'Korea', label: { en: 'South Korea', hans: '韩国', hant: '韓國', ja: '韓国', ko: '한국', fr: 'Corée du Sud', de: 'Südkorea' } },
  { code: 'US', query: 'United States', label: { en: 'United States', hans: '美国', hant: '美國', ja: 'アメリカ', ko: '미국', fr: 'États-Unis', de: 'USA' } },
  { code: 'SG', query: 'Singapore', label: { en: 'Singapore', hans: '新加坡', hant: '新加坡', ja: 'シンガポール', ko: '싱가포르', fr: 'Singapour', de: 'Singapur' } },
  { code: 'EU', query: 'Europe', label: { en: 'Europe 30+', hans: '欧洲 30+ 国', hant: '歐洲 30+ 國', ja: 'ヨーロッパ 30+ カ国', ko: '유럽 30+ 개국', fr: 'Europe 30+ pays', de: 'Europa 30+ Länder' } },
  { code: 'HK', query: 'Hong Kong', label: { en: 'Hong Kong & Macao', hans: '中国港澳', hant: '港澳地區', ja: '香港・マカオ', ko: '홍콩·마카오', fr: 'Hong Kong & Macao', de: 'Hongkong & Macau' } },
];

function formatFromPrice(locale: string | undefined, price: number): string {
  const formatted = `$${price.toFixed(2)}`;
  if (locale === 'zh-Hans' || locale === 'zh-Hant') return `${formatted} 起`;
  if (locale === 'ja') return `${formatted}〜`;
  if (locale === 'ko') return `${formatted}~`;
  if (locale === 'fr') return `dès ${formatted}`;
  if (locale === 'de') return `ab ${formatted}`;
  return `from ${formatted}`;
}

export const HomePage = React.memo(function HomePage({ locale, config, onNavigate, onAddToCart }: HomePageProps) {
  useHardwareHash();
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
  const [destPrices, setDestPrices] = React.useState<Record<string, number>>({});
  const [filmOpen, setFilmOpen] = React.useState(false);

  const mallLocale = locale === 'zh-Hans' || locale === 'zh-Hant' ? locale : 'en';
  const mallSearchUrl = `https://esim.bokmoo.com/${mallLocale}/search`;

  const submitSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = searchValue.trim();
    window.location.assign(value ? `${mallSearchUrl}?q=${encodeURIComponent(value)}` : mallSearchUrl);
  };

  const heroCardAlt = t({
    en: 'The BOKMOO Bluetooth Smart eSIM card floating above a misty mountain lake',
    hans: 'BOKMOO 蓝牙智能 eSIM 卡悬浮于雾山湖泊之上',
    hant: 'BOKMOO 藍牙智慧 eSIM 卡懸浮於霧山湖泊之上',
    ja: '霧の山湖に浮かぶ BOKMOO Bluetooth スマート eSIM カード',
    ko: '안개 낀 산악 호수 위에 떠 있는 BOKMOO 블루투스 스마트 eSIM 카드',
    fr: 'La carte eSIM intelligente Bluetooth BOKMOO flottant au-dessus d’un lac brumeux',
    de: 'Die BOKMOO Bluetooth Smart eSIM-Karte über einem nebligen Bergsee',
  });

  return (
    <div className="min-h-screen bg-[#090A0D] text-[var(--bokmoo-ink)]">
      <Christmas locale={locale} />
      {/* 1. Centered Dramatic Misty Mountain Lake Hero (Stitch Desktop & Mobile parity) */}
      <section className="bokmoo-hero-stage" data-purpose="hero-section">
        <HeroMistyBackdrop />
        <div className="bokmoo-hero-headline">
          <h1>
            {t({
              en: 'One Physical Card, Multiple eSIMs.',
              hans: '一张实体卡，多个 eSIM。',
              hant: '一張實體卡，多個 eSIM。',
              ja: '一枚の物理カードで、複数の eSIM。',
              ko: '하나의 물리 카드, 여러 개의 eSIM.',
              fr: 'Une carte physique, plusieurs eSIM.',
              de: 'Eine physische Karte, mehrere eSIMs.',
            })}
          </h1>
          <p>
            {t({
              en: 'Bring eSIM to compatible phones without built-in eSIM.',
              hans: '让没有内置 eSIM 的兼容手机也能使用 eSIM。',
              hant: '讓沒有內建 eSIM 的相容手機也能使用 eSIM。',
              ja: 'eSIM 非対応のスマートフォンでも eSIM が使えるようになります。',
              ko: 'eSIM이 내장되지 않은 호환 휴대폰에서도 eSIM을 사용할 수 있습니다.',
              fr: 'Apportez l’eSIM aux téléphones compatibles sans eSIM intégrée.',
              de: 'Bringt eSIM auf kompatible Smartphones ohne integrierte eSIM.',
            })}
          </p>
        </div>

        {/* Centered 3D floating Bluetooth card with golden edge & water reflection */}
        <HeroFloatingCard label={heroCardAlt} />

        {/* Centered circular watch-film trigger (opens real narrated product film modal) */}
        <div className="bokmoo-hero-bottom">
          <button
            className="bokmoo-hero-watch"
            data-purpose="watch-film-trigger"
            onClick={() => setFilmOpen(true)}
            type="button"
          >
            <span className="bokmoo-hero-watch-ring" aria-hidden="true">
              <svg viewBox="0 0 80 80" aria-hidden="true">
                <circle cx="40" cy="40" r="38" fill="#04050866" stroke="currentColor" strokeWidth="1.6" />
                <path fill="currentColor" d="M33 26L55 40 33 54Z" />
              </svg>
            </span>
            <span className="bokmoo-hero-watch-label">
              {t({
                en: 'Watch Film  00:36',
                hans: '观看短片 00:36',
                hant: '觀看短片 00:36',
                ja: 'ムービーを見る 00:36',
                ko: '영상 보기 00:36',
                fr: 'Voir le film 00:36',
                de: 'Film ansehen 00:36',
              })}
            </span>
          </button>
          <p className="bokmoo-hero-mobile-meta" data-purpose="hero-proof">
            {t({
              en: 'Alipay · WeChat Pay · Apple Pay · Stripe · 190+ Destinations',
              hans: '支付宝 · 微信支付 · Apple Pay · Stripe · 覆盖 190+ 国家',
              hant: '支付寶 · 微信支付 · Apple Pay · Stripe · 覆蓋 190+ 國家',
              ja: 'Alipay・WeChat Pay・Apple Pay・Stripe · 190+ の国と地域',
              ko: 'Alipay · WeChat Pay · Apple Pay · Stripe · 190+ 국가 지원',
              fr: 'Alipay · WeChat Pay · Apple Pay · Stripe · 190+ destinations',
              de: 'Alipay · WeChat Pay · Apple Pay · Stripe · 190+ Reiseziele',
            })}
          </p>
        </div>
      </section>

      {/* 2. Dual Architectural Plinths + Centered Atelier Comparison Table */}
      <HardwareSection
        config={config}
        locale={locale}
        onAddToCart={onAddToCart}
        onDestinationPrices={setDestPrices}
        onNavigate={onNavigate}
      />

      {/* 3. App Showcase (Desktop: Left Copy + Primary Gold CTA + Store Pills | Right Real PhoneCardPage) */}
      <section className="bokmoo-app-section" data-purpose="app-showcase" id="products">
        <div className="bokmoo-app-grid">
          <div className="bokmoo-app-copy">
            <span className="bokmoo-section-kicker">BOKMOO APP</span>
            <h2>
              {t({
                en: 'Switch Profiles, Not Cards.',
                hans: '换配置，不换卡。',
                hant: '換設定，不換卡。',
                ja: 'カードを替えず、プロファイルを切替。',
                ko: '유심은 그대로, 프로필만 전환.',
                fr: 'Changez de profil, pas de carte.',
                de: 'Profile wechseln, nicht die Karte.',
              })}
            </h2>
            <p>
              {t({
                en: 'Manage multiple eSIM plans wirelessly inside the BOKMOO App, track data usage in real time, and purchase destination packages directly — no card reader or SIM pin needed.',
                hans: '在 BOKMOO App 内无线管理多个 eSIM 套餐、实时查看流量，并直接选购全球目的地套餐，无需取卡针或读卡器。',
                hant: '在 BOKMOO App 內無線管理多個 eSIM 方案、即時查看流量，並直接選購全球目的地方案，無需退卡針或讀卡器。',
                ja: 'BOKMOO アプリ内で複数の eSIM プランを無線管理し、データ残量をリアルタイム確認。リーダーやピン不要で世界のプランを直接購入できます。',
                ko: 'BOKMOO 앱에서 여러 eSIM 요금제를 무선으로 관리하고 실시간 데이터를 확인하며, 리더기나 핀 없이 전 세계 요금제를 바로 구매하세요.',
                fr: 'Gérez plusieurs forfaits eSIM sans fil dans l’app BOKMOO, suivez votre data en temps réel et achetez vos forfaits directement, sans lecteur ni épingle SIM.',
                de: 'Verwalten Sie mehrere eSIM-Tarife drahtlos in der BOKMOO App, prüfen Sie Daten in Echtzeit und kaufen Sie Reise-Pakete direkt – ohne Kartenleser.',
              })}
            </p>
            <div className="bokmoo-app-actions">
              <a
                className="bokmoo-gold-cta"
                href={`/${locale || 'en'}/download/app`}
                onClick={(event) => {
                  event.preventDefault();
                  openHref('/download/app');
                }}
              >
                {t({
                  en: 'Download BOKMOO App →',
                  hans: '下载 BOKMOO App →',
                  hant: '下載 BOKMOO App →',
                  ja: 'BOKMOO アプリをダウンロード →',
                  ko: 'BOKMOO 앱 다운로드 →',
                  fr: 'Télécharger l’app BOKMOO →',
                  de: 'BOKMOO App herunterladen →',
                })}
              </a>
            </div>
            <div className="bokmoo-store-pills">
              {[
                { label: 'App Store', href: APP_STORE_URL },
                { label: 'Google Play', href: GOOGLE_PLAY_URL },
                { label: 'Direct APK', href: DIRECT_APK_URL },
              ].map((store) => (
                <a
                  href={store.href}
                  key={store.label}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  {store.label}
                </a>
              ))}
            </div>
          </div>

          <div className="bokmoo-app-phone-wrap" data-purpose="app-phone-mockup">
            <PhoneCardPage locale={locale} />
          </div>
        </div>
      </section>

      {/* 4. Global Destination Explorer (Dark Rounded Slate Showcase) */}
      <section className="bokmoo-dest-section" data-purpose="destination-search" id="destinations">
        <div className="bokmoo-dest-shell">
          <div className="bokmoo-dest-head">
            <span className="bokmoo-section-kicker">GLOBAL PLANS · 190+ DESTINATIONS</span>
            <h2>
              {t({
                en: 'Find Your Destination',
                hans: '找到你的目的地',
                hant: '找到你的目的地',
                ja: '目的地を探す',
                ko: '목적지 찾기',
                fr: 'Trouvez votre destination',
                de: 'Finden Sie Ihr Reiseziel',
              })}
            </h2>
            <p>
              {t({
                en: 'Covering 190+ countries and regions — buy and write in seconds, or freely import any standard third-party eSIM QR code.',
                hans: '覆盖全球 190+ 国家与地区，即买即写；也可自由导入任意第三方标准 eSIM 二维码。',
                hant: '覆蓋全球 190+ 國家與地區，即買即寫；也可自由匯入任意第三方標準 eSIM QR Code。',
                ja: '世界 190 以上の国と地域に対応。購入後すぐ書き込みでき、他社の標準 eSIM QR も自由に利用可能です。',
                ko: '전 세계 190+ 국가 및 지역 지원 — 구매 즉시 기록하고 타사 표준 eSIM QR 코드도 자유롭게 등록하세요.',
                fr: 'Couverture dans 190+ pays et régions : achetez et écrivez instantanément, ou importez tout QR code eSIM standard.',
                de: 'In 190+ Ländern und Regionen verfügbar – sofort kaufen & schreiben oder jeden Standard-eSIM-QR importieren.',
              })}
            </p>
          </div>

          <form className="bokmoo-dest-form" onSubmit={submitSearch}>
            <div className="bokmoo-dest-search-box">
              <svg className="bokmoo-dest-search-icon" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.9" />
              </svg>
              <input
                aria-label={t({ en: 'Search a country or region', hans: '搜索国家或地区', hant: '搜尋國家或地區', ja: '国または地域を検索', ko: '국가 또는 지역 검색', fr: 'Rechercher un pays ou une région', de: 'Land oder Region suchen' })}
                className="bokmoo-dest-search-input"
                onChange={(event) => setSearchValue(event.target.value)}
                placeholder={t({
                  en: 'Search a country or region, e.g. Japan, US, Europe...',
                  hans: '搜索国家或地区，例如：日本、美国、欧洲...',
                  hant: '搜尋國家或地區，例如：日本、美國、歐洲...',
                  ja: '国や地域を検索（例：日本、アメリカ、ヨーロッパ…）',
                  ko: '국가 또는 지역 검색 (예: 일본, 미국, 유럽...)',
                  fr: 'Rechercher un pays ou une région, ex. Japon, États-Unis...',
                  de: 'Land oder Region suchen, z. B. Japan, USA, Europa...',
                })}
                type="text"
                value={searchValue}
              />
              <button
                aria-label={t({ en: 'Search', hans: '搜索', hant: '搜索', ja: '検索', ko: '검색', fr: 'Rechercher', de: 'Suchen' })}
                className="bokmoo-dest-go"
                type="submit"
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2.3" viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M5 12h14M13 6l6 6-6 6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
          </form>

          <div className="bokmoo-dest-grid" data-purpose="popular-destinations">
            {POPULAR_DESTINATIONS.map((dest) => {
              const minPrice = destPrices[dest.code];
              return (
                <a
                  className="bokmoo-dest-chip"
                  href={`${mallSearchUrl}?q=${encodeURIComponent(dest.query)}`}
                  key={dest.query}
                  rel="noopener noreferrer"
                  target="_blank"
                >
                  <div className="bokmoo-dest-chip-left">
                    <strong className="bokmoo-dest-chip-name">
                      {(dest.code === 'HK' ? ['hk', 'mo'] : [dest.code.toLowerCase()]).map(code => (
                        <img alt="" key={code} width="20" height="15" loading="lazy" src={`/flags/${code}.svg`} onError={e => { e.currentTarget.hidden = true; }} />
                      ))}
                      {t(dest.label)}
                    </strong>
                    <span className="bokmoo-dest-chip-net">4G / 5G</span>
                  </div>
                  <span className="bokmoo-dest-chip-from">
                    {minPrice !== undefined ? `${formatFromPrice(locale, minPrice)} ›` : `${t({ en: 'Explore', hans: '查看套餐', hant: '查看方案', ja: '見る', ko: '보기', fr: 'Voir', de: 'Ansehen' })} ›`}
                  </span>
                </a>
              );
            })}
          </div>

          <div className="bokmoo-dest-more">
            <a href={`https://esim.bokmoo.com/${mallLocale}`} rel="noopener noreferrer" target="_blank">
              {t({
                en: 'View all 190+ country & region plans →',
                hans: '查看全部 190+ 国家与地区套餐 →',
                hant: '查看全部 190+ 國家與地區方案 →',
                ja: '190 以上の国・地域プランをすべて見る →',
                ko: '190+ 전체 국가 및 지역 요금제 보기 →',
                fr: 'Voir tous les forfaits (190+ destinations) →',
                de: 'Alle 190+ Länder- und Regionentarife ansehen →',
              })}
            </a>
          </div>
        </div>
      </section>

      {/* 5. Atelier 2-Column Editorial FAQ */}
      <section className="bokmoo-faq-section" data-purpose="faq-section" id="support">
        <div className="bokmoo-faq-layout">
          <div className="bokmoo-faq-aside">
            <span className="bokmoo-section-kicker">SUPPORT</span>
            <h2>
              {t({ en: 'FAQ', hans: '常见问题', hant: '常見問題', ja: 'よくある質問', ko: '자주 묻는 질문', fr: 'FAQ', de: 'Häufige Fragen' })}
            </h2>
            <p>
              {t({
                en: 'Answers on phone compatibility, shipping timelines, payment methods, and eSIM data plans.',
                hans: '关于机型兼容、物流时效、支付与流量套餐的常见解答。',
                hant: '關於機型相容、物流時效、付款與流量方案的常見解答。',
                ja: '対応端末・配送日数・お支払い・データプランに関するよくある質問。',
                ko: '기기 호환성, 배송 기간, 결제 수단 및 데이터 요금제에 대한 안내입니다.',
                fr: 'Réponses sur la compatibilité, la livraison, les paiements et les forfaits eSIM.',
                de: 'Antworten zu Gerätekompatibilität, Versand, Zahlung und eSIM-Datentarifen.',
              })}
            </p>
            <a
              className="bokmoo-faq-all"
              href={`/${locale || 'en'}/help`}
              onClick={(event) => {
                event.preventDefault();
                openHref('/help');
              }}
            >
              {t({ en: 'View all help →', hans: '查看全部帮助 →', hant: '查看全部幫助 →', ja: 'ヘルプをすべて見る →', ko: '전체 도움말 보기 →', fr: 'Voir toute l’aide →', de: 'Alle Hilfethemen ansehen →' })}
            </a>
          </div>

          <div className="bokmoo-faq-list">
            {[
              {
                q: {
                  en: 'Is my phone compatible with BOKMOO? Does it work on mainland China iPhones?',
                  hans: '我的手机是否兼容 BOKMOO？国行 iPhone 能用吗？',
                  hant: '我的手機是否相容 BOKMOO？無原生 eSIM 的 iPhone 能用嗎？',
                  ja: '自分のスマホは BOKMOO に対応していますか？eSIM 非対応 iPhone でも使えますか？',
                  ko: '내 휴대폰도 BOKMOO와 호환되나요? eSIM 미지원 iPhone도 되나요?',
                  fr: 'Mon téléphone est-il compatible BOKMOO ? Fonctionne-t-il sur iPhone sans eSIM ?',
                  de: 'Ist mein Smartphone kompatibel? Funktioniert es auf iPhones ohne eSIM?',
                },
                a: {
                  en: 'Yes. Any iPhone (including mainland China models) or Android phone with a physical SIM slot works with the BOKMOO Smart eSIM Card — insert the card and switch multiple eSIM profiles over Bluetooth in the app. The direct-write BOKMOO Card is built for compatible Android phones.',
                  hans: '可以。国行 / 海外 iPhone 及安卓机只要有实体 SIM 卡槽，均可选购 BOKMOO 智能 eSIM 卡，通过蓝牙在 App 内直接写入和切换多个 eSIM 配置；直写版实体卡适用于支持直写的安卓机型。',
                  hant: '可以。iPhone 及 Android 手機只要有實體 SIM 卡槽，皆可選購 BOKMOO 智慧 eSIM 卡，透過藍牙在 App 內直接寫入與切換多個 eSIM 設定檔；直寫版實體卡適用於支援直寫的 Android 機型。',
                  ja: 'はい。物理 SIM スロットがある iPhone・Android 端末なら BOKMOO スマート eSIM カードを利用でき、Bluetooth 経由でアプリから複数の eSIM を書き込み・切替できます。直書版カードは対応 Android 向けです。',
                  ko: '네. 물리 SIM 슬롯이 있는 iPhone 및 Android 휴대폰 모두 BOKMOO 스마트 eSIM 카드를 사용해 블루투스로 앱에서 여러 eSIM 프로필을 기록·전환할 수 있습니다. 직접 쓰기 카드는 지원 Android 전용입니다.',
                  fr: 'Oui. Tout iPhone ou Android avec tiroir SIM physique fonctionne avec la Carte eSIM intelligente BOKMOO via Bluetooth dans l’application. La carte à écriture directe est dédiée aux Android compatibles.',
                  de: 'Ja. Jedes iPhone oder Android-Gerät mit physischem SIM-Slot funktioniert mit der BOKMOO Smart eSIM-Karte per Bluetooth in der App. Die Direktschreib-Karte ist für kompatible Android-Geräte gedacht.',
                },
              },
              {
                q: {
                  en: 'How fast is shipping and delivery?',
                  hans: '下单后多久发货，一般几天能送到？',
                  hant: '下單後多久出貨，一般幾天能送到？',
                  ja: '発送から到着まで何日かかりますか？',
                  ko: '주문 후 배송은 얼마나 걸리나요?',
                  fr: 'Quels sont les délais d’expédition et de livraison ?',
                  de: 'Wie schnell erfolgt der Versand und die Lieferung?',
                },
                a: {
                  en: 'Delivery takes within 3 days in Mainland China and 7–15 days overseas, with end-to-end shipment tracking included.',
                  hans: '中国大陆地区通常 3 天内送达，海外地区约 7–15 天送达，发货后均提供全程物流追踪。',
                  hant: '中國大陸地區通常 3 天內送達，海外地區約 7–15 天送達，出貨後皆提供全程物流追蹤。',
                  ja: '中国本土は通常 3 日以内、海外は 7〜15 日でお届けします。発送後は全行程の追跡が可能です。',
                  ko: '중국 본토는 보통 3일 이내, 해외는 약 7~15일 이내 배송되며 전 구간 배송 추적이 제공됩니다.',
                  fr: 'Livraison en 3 jours en Chine continentale et sous 7 à 15 jours à l’international, avec suivi complet.',
                  de: 'Lieferung innerhalb von 3 Tagen in Festlandchina und 7–15 Tagen weltweit, inklusive Sendungsverfolgung.',
                },
              },
              {
                q: {
                  en: 'Which payment methods are supported?',
                  hans: '支持哪些支付方式？',
                  hant: '支援哪些付款方式？',
                  ja: 'どの決済方法に対応していますか？',
                  ko: '어떤 결제 수단을 지원하나요?',
                  fr: 'Quels moyens de paiement sont acceptés ?',
                  de: 'Welche Zahlungsmethoden werden unterstützt?',
                },
                a: {
                  en: 'Checkout supports Alipay, WeChat Pay, Apple Pay, and Stripe credit/debit cards worldwide.',
                  hans: '支持支付宝、微信支付、Apple Pay 以及 Stripe 国际信用卡/借记卡支付，海内外均可顺畅下单。',
                  hant: '支援支付寶、微信支付、Apple Pay 以及 Stripe 國際信用卡／簽帳金融卡付款，海內外皆可順暢下單。',
                  ja: 'Alipay、WeChat Pay、Apple Pay、および Stripe の国際クレジットカード・デビットカードに対応しています。',
                  ko: 'Alipay, WeChat Pay, Apple Pay 및 Stripe 해외 신용/체크카드 결제를 모두 지원합니다.',
                  fr: 'Paiement par Alipay, WeChat Pay, Apple Pay et cartes bancaires internationales via Stripe.',
                  de: 'Zahlung per Alipay, WeChat Pay, Apple Pay sowie internationale Kredit-/Debitkarten über Stripe.',
                },
              },
              {
                q: {
                  en: 'Is the hardware a one-time purchase? Does it work with third-party eSIM QR codes?',
                  hans: '硬件是一次买断吗？支持第三方 eSIM 二维码吗？',
                  hant: '硬體是一次買斷嗎？支援第三方 eSIM QR Code 嗎？',
                  ja: 'ハードウェアは買い切りですか？他社の eSIM QR コードも使えますか？',
                  ko: '하드웨어는 일회성 구매인가요? 타사 eSIM QR 코드도 지원하나요?',
                  fr: 'Le matériel est-il un achat unique ? Accepte-t-il les QR codes eSIM tiers ?',
                  de: 'Ist die Hardware ein Einmalkauf? Funktionieren Drittanbieter-eSIM-QR-Codes?',
                },
                a: {
                  en: 'Yes — one-time purchase with no monthly fee, reusable across trips. BOKMOO is open-standard and never platform-locked: use plans from the BOKMOO mall or import any standard GSMA eSIM QR code worldwide.',
                  hans: '是的，硬件一次买断、终身复用无月租。BOKMOO 采用开放标准 eSIM 协议，不锁平台，既可在 BOKMOO 商城选购，也支持导入全球任意运营商或第三方平台的标准 eSIM 二维码。',
                  hant: '是的，硬體一次買斷、終身複用無月租。BOKMOO 採用開放標準 eSIM 協定，不鎖平台，既可在 BOKMOO 商城選購，也支援匯入全球任意電信商或第三方平台的標準 eSIM QR Code。',
                  ja: 'はい、買い切り・月額費用なしで何度でも再利用できます。オープン標準のため、BOKMOO モールに加え世界中の通信事業者や他社の標準 eSIM QR コードも利用可能です。',
                  ko: '네. 일회성 구매로 월 구독료 없이 계속 재사용할 수 있으며, 오픈 표준 eSIM을 지원해 BOKMOO 몰과 전 세계 타사 표준 eSIM QR 코드를 모두 사용할 수 있습니다.',
                  fr: 'Oui : achat unique sans abonnement, réutilisable à chaque voyage. BOKMOO suit le standard ouvert GSMA et accepte aussi tout QR code eSIM tiers.',
                  de: 'Ja – Einmalkauf ohne Grundgebühr, auf jeder Reise wiederverwendbar. BOKMOO ist offen nach GSMA-Standard und akzeptiert jeden Standard-eSIM-QR.',
                },
              },
              {
                q: {
                  en: 'Does the card include data? How do I top up or add plans?',
                  hans: '买卡包含流量吗？流量用完如何续购？',
                  hant: '買卡包含流量嗎？流量用完如何續購？',
                  ja: 'カードにデータは含まれますか？追加購入はどのように行いますか？',
                  ko: '카드 구매 시 데이터가 포함되어 있나요? 추가 구매는 어떻게 하나요?',
                  fr: 'La carte inclut-elle des données ? Comment ajouter un forfait ?',
                  de: 'Enthält die Karte Datenvolumen? Wie buche ich Tarife nach?',
                },
                a: {
                  en: 'Hardware and data plans are sold separately with no forced bundles. Whenever you travel, pick a destination plan in the BOKMOO App or eSIM mall and write it to your card in seconds.',
                  hans: '硬件与流量套餐分开购买，避免捆绑消费。收到卡后可随时在 BOKMOO App 或 eSIM 商城按目的地随买随用，几秒内写入激活。',
                  hant: '硬體與流量方案分開購買，避免綁定消費。收到卡後可隨時在 BOKMOO App 或 eSIM 商城按目的地隨買隨用，幾秒內寫入啟用。',
                  ja: 'ハードウェアとデータプランは別売です。旅行時に BOKMOO アプリや eSIM モールから目的地プランを選び、数秒で書き込んで開通できます。',
                  ko: '하드웨어와 데이터 요금제는 별도로 판매됩니다. 여행 시 BOKMOO 앱이나 eSIM 몰에서 목적지 요금제를 선택해 몇 초 만에 기록·활성화하세요.',
                  fr: 'Le matériel et les forfaits data sont vendus séparément. Achetez un forfait dans l’app BOKMOO ou la boutique eSIM et activez-le en quelques secondes.',
                  de: 'Hardware und Datentarife sind getrennt. Wählen Sie vor der Reise einfach ein Paket in der BOKMOO App oder im eSIM-Shop und aktivieren Sie es in Sekunden.',
                },
              },
            ].map((item) => (
              <details className="bokmoo-faq-item" key={item.q.en}>
                <summary className="bokmoo-faq-summary">
                  <span>{t(item.q)}</span>
                </summary>
                <p className="bokmoo-faq-answer">{t(item.a)}</p>
              </details>
            ))}
          </div>
        </div>
      </section>

      {/* 6. Closing Conversion CTA */}
      <section className="bokmoo-closing-cta" data-purpose="closing-cta">
        <div className="bokmoo-closing-cta-card">
          <span className="bokmoo-section-kicker">YOUR GLOBAL PARTNER</span>
          <h2 className="bokmoo-closing-cta-title">
            {t({
              en: 'One Card, Borderless Connectivity.',
              hans: '一张卡，开启无界连接。',
              hant: '一張卡，開啟無界連線。',
              ja: '一枚のカードで、ボーダレスな接続へ。',
              ko: '하나의 카드로 시작하는 경계 없는 연결.',
              fr: 'Une carte, une connectivité sans frontières.',
              de: 'Eine Karte, grenzenlose Konnektivität.',
            })}
          </h2>
          <p className="bokmoo-closing-cta-copy">
            {t({
              en: 'One-time hardware buy · 3d China / 7–15d global delivery · Works with any standard eSIM QR',
              hans: '硬件一次买断无月租 · 大陆 3 天内送达，海外 7–15 天 · 支持任意标准 eSIM 二维码',
              hant: '硬體一次買斷無月租 · 大陸 3 天內送達，海外 7–15 天 · 支援任意標準 eSIM QR Code',
              ja: 'ハードウェア買い切り・月額なし · 中国本土 3 日／海外 7〜15 日配送 · 標準 eSIM QR 対応',
              ko: '하드웨어 일회성 구매 · 중국 3일 / 해외 7~15일 배송 · 모든 표준 eSIM QR 지원',
              fr: 'Achat unique sans abonnement · Livraison 3 j Chine / 7–15 j monde · Tout QR eSIM standard',
              de: 'Einmalkauf ohne Grundgebühr · 3 T. China / 7–15 T. weltweit · Jeder Standard-eSIM-QR',
            })}
          </p>
          <div className="bokmoo-closing-cta-actions">
            <button
              className="bokmoo-gold-cta"
              onClick={() => goToHardware(onNavigate)}
              type="button"
            >
              {t({
                en: 'Choose a Card →',
                hans: '立即选卡 →',
                hant: '立即選卡 →',
                ja: 'カードを選ぶ →',
                ko: '카드 선택하기 →',
                fr: 'Choisir une carte →',
                de: 'Karte wählen →',
              })}
            </button>
            <a
              className="bokmoo-outline-cta"
              href={`https://esim.bokmoo.com/${mallLocale}`}
              rel="noopener noreferrer"
              target="_blank"
            >
              {t({
                en: 'Browse Global Plans',
                hans: '浏览全球套餐',
                hant: '瀏覽全球方案',
                ja: 'グローバルプランを見る',
                ko: '글로벌 요금제 보기',
                fr: 'Parcourir les forfaits',
                de: 'Globale Tarife ansehen',
              })}
            </a>
          </div>
        </div>
      </section>

      {/* Cinema modal for the brand film */}
      <PromoFilmModal config={config} locale={locale} onClose={() => setFilmOpen(false)} open={filmOpen} />
    </div>
  );
});
