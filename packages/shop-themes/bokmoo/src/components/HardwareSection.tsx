import React from 'react';
import type { Product } from 'shared/src/types/product';
import type { HomePageProps } from 'shared/src/types/theme';
import {
  displayProductTitle,
  getBokmooCatalog,
  mapBokmooApiProductToThemeProduct,
  normalizeProductForTheme,
  resolveBokmooMediaUrl,
  type BokmooApiProduct,
} from '../lib/api';
import { cardKindOf, cardName, type CardKind } from '../lib/card-copy';
import { HARDWARE_SECTION_ID } from '../lib/hardware';
import { CardOnPlinth } from './CardArt';
import { saleFor, useActiveSales } from '../lib/sale';
import { pickCopy, resolveBokmooSiteConfig } from '../site';
import { SalePrice } from './SalePrice';

type Copy = { en: string; hans: string; hant: string; ja?: string; ko?: string; fr?: string; de?: string };

const KICKER: Copy = { en: 'HARDWARE & DEVICES', hans: 'HARDWARE & DEVICES', hant: 'HARDWARE & DEVICES', ja: 'HARDWARE & DEVICES', ko: 'HARDWARE & DEVICES', fr: 'HARDWARE & DEVICES', de: 'HARDWARE & DEVICES' };
const TITLE: Copy = {
  en: 'Choose Your BOKMOO Hardware',
  hans: '选择你的 BOKMOO 硬件',
  hant: '選擇你的 BOKMOO 硬體',
  ja: 'BOKMOO ハードウェアを選ぶ',
  ko: 'BOKMOO 하드웨어 선택하기',
  fr: 'Choisissez votre matériel BOKMOO',
  de: 'Wählen Sie Ihr BOKMOO-Hardware',
};
const LEAD: Copy = {
  en: 'Two physical eSIM cards, one-time purchase with no monthly fee. Add destination data plans anytime in the app.',
  hans: '两款实体 eSIM 卡，一次买断无月租；流量套餐可随时在 App 商城按需选购。',
  hant: '兩款實體 eSIM 卡，一次買斷無月租；流量方案可隨時在 App 商城按需選購。',
  ja: '買い切り・月額費用なしの 2 種類の物理 eSIM カード。データプランはアプリからいつでも追加できます。',
  ko: '월 구독료 없는 일회성 구매 물리 eSIM 카드 2종. 데이터 요금제는 앱에서 언제든 추가할 수 있습니다.',
  fr: 'Deux cartes eSIM physiques, achat unique sans abonnement. Ajoutez des forfaits data à tout moment dans l’application.',
  de: 'Zwei physische eSIM-Karten als Einmalkauf ohne Grundgebühr. Datentarife jederzeit flexibel in der App zubuchen.',
};

const STANDARD_BADGE: Copy = {
  en: 'Direct-Write · Android',
  hans: '直写版 · 安卓适用',
  hant: '直寫版 · Android 適用',
  ja: '直接書込 · Android対応',
  ko: '직접 쓰기 · Android 지원',
  fr: 'Écriture directe · Android',
  de: 'Direktschreiben · Android',
};

const RECOMMENDED: Copy = {
  en: 'Recommended · iPhone & Android',
  hans: '推荐 · 国行 iPhone 及安卓适用',
  hant: '推薦 · iPhone 及 Android 適用',
  ja: 'おすすめ · iPhone・Android対応',
  ko: '추천 · iPhone·Android 지원',
  fr: 'Recommandé · iPhone & Android',
  de: 'Empfohlen · iPhone & Android',
};

const CARD_SUB_LINE_1: Record<CardKind, Copy> = {
  'plug-in': {
    en: 'For Android phones with direct eSIM write',
    hans: '支持直写的安卓手机',
    hant: '支援直寫的 Android 手機',
    ja: '直接書き込み対応の Android 端末向け',
    ko: '직접 쓰기 지원 Android 휴대폰용',
    fr: 'Pour téléphones Android à écriture directe',
    de: 'Für Android-Geräte mit Direktschreiben',
  },
  bluetooth: {
    en: 'Compatible iPhone & Android phones',
    hans: '兼容的 iPhone 和安卓手机',
    hant: '相容的 iPhone 與 Android 手機',
    ja: '対応する iPhone・Android 端末向け',
    ko: '호환되는 iPhone 및 Android 휴대폰용',
    fr: 'iPhone et téléphones Android compatibles',
    de: 'Kompatible iPhone- und Android-Geräte',
  },
};

const CARD_SUB_LINE_2: Record<CardKind, Copy> = {
  'plug-in': {
    en: 'Write in the app, no Bluetooth pairing needed',
    hans: 'App 写入，无需蓝牙配对',
    hant: 'App 寫入，無需藍牙配對',
    ja: 'アプリから直接書き込み、Bluetooth ペアリング不要',
    ko: '앱에서 직접 기록, 블루투스 페어링 불필요',
    fr: 'Écriture dans l’app, sans jumelage Bluetooth',
    de: 'Schreiben per App, kein Bluetooth-Pairing nötig',
  },
  bluetooth: {
    en: 'Connect over Bluetooth to switch profiles in the app',
    hans: '蓝牙连接 App，切换多个配置',
    hant: '藍牙連接 App，切換多個設定檔',
    ja: 'Bluetooth でアプリ接続し、複数プロファイルを切替',
    ko: '블루투스로 앱에 연결해 여러 프로필 전환',
    fr: 'Connexion Bluetooth à l’app pour changer de profils',
    de: 'Per Bluetooth mit der App mehrere Profile wechseln',
  },
};

const MOBILE_POINTS: Record<CardKind, Copy[]> = {
  'plug-in': [
    {
      en: 'Plug in and write eSIM profiles directly via the BOKMOO app',
      hans: '插卡即用，通过 BOKMOO App 直接写入 eSIM 配置',
      hant: '插卡即用，透過 BOKMOO App 直接寫入 eSIM 設定檔',
      ja: '差し込むだけで BOKMOO アプリから直接 eSIM を書き込み',
      ko: '꽂아서 BOKMOO 앱으로 바로 eSIM 프로필 작성',
      fr: 'Insérez et écrivez vos profils eSIM directement via l’app BOKMOO',
      de: 'Einstecken und eSIM-Profile direkt über die BOKMOO App schreiben',
    },
    {
      en: 'Works with BOKMOO mall and any standard third-party eSIM QR',
      hans: '支持 BOKMOO 商城及任意第三方标准 eSIM 二维码',
      hant: '支援 BOKMOO 商城及任意第三方標準 eSIM QR Code',
      ja: 'BOKMOO モール・他社の標準 eSIM QR コードに対応',
      ko: 'BOKMOO 몰 및 모든 표준 제3자 eSIM QR 코드 지원',
      fr: 'Compatible boutique BOKMOO et tout QR code eSIM standard',
      de: 'Kompatibel mit BOKMOO-Shop und jedem Standard-eSIM-QR',
    },
    {
      en: 'Great as a second number or lightweight travel backup',
      hans: '适合作为备用号码或轻量旅行第二卡',
      hant: '適合作為備用門號或輕量旅行第二卡',
      ja: 'サブ回線や旅行用バックアップに最適',
      ko: '보조 번호나 가벼운 여행용 세컨드 카드로 적합',
      fr: 'Idéal comme second numéro ou secours de voyage',
      de: 'Ideal als Zweitnummer oder kompaktes Reise-Backup',
    },
  ],
  bluetooth: [
    {
      en: 'Connects over Bluetooth to manage multiple eSIM plans wirelessly',
      hans: '蓝牙直连 BOKMOO App，无线管理多个 eSIM 套餐',
      hant: '藍牙直連 BOKMOO App，無線管理多個 eSIM 方案',
      ja: 'Bluetooth で BOKMOO アプリに接続し複数 eSIM を無線管理',
      ko: '블루투스로 BOKMOO 앱에 연결해 여러 eSIM 요금제 무선 관리',
      fr: 'Connexion Bluetooth à l’app BOKMOO pour gérer plusieurs eSIM',
      de: 'Per Bluetooth mit der BOKMOO App mehrere eSIMs drahtlos verwalten',
    },
    {
      en: 'Switch profiles in seconds — no card reader or SIM tray pin',
      hans: '几秒内空中切卡，无需取卡针或读卡器',
      hant: '幾秒內空中切卡，無需退卡針或讀卡器',
      ja: '数秒でプロファイル切替、リーダーや SIM ピン不要',
      ko: '몇 초 만에 무선 전환, 리더기나 유심 핀 불필요',
      fr: 'Changement en quelques secondes, sans lecteur ni épingle SIM',
      de: 'Wechsel in Sekunden – ohne Kartenleser oder SIM-Nadel',
    },
    {
      en: 'Works with BOKMOO mall and any standard third-party eSIM QR',
      hans: '支持 BOKMOO 商城及任意第三方标准 eSIM 二维码',
      hant: '支援 BOKMOO 商城及任意第三方標準 eSIM QR Code',
      ja: 'BOKMOO モール・他社の標準 eSIM QR コードに対応',
      ko: 'BOKMOO 몰 및 모든 표준 제3자 eSIM QR 코드 지원',
      fr: 'Compatible boutique BOKMOO et tout QR code eSIM standard',
      de: 'Kompatibel mit BOKMOO-Shop und jedem Standard-eSIM-QR',
    },
  ],
};

const TRUST_LINE_1: Copy = {
  en: 'One-time buy, no monthly fee  ·  Data plans sold separately  ·  Online support',
  hans: '硬件一次买断，无月租　 ·　 流量套餐另购　 ·　 在线客服支持',
  hant: '硬體一次買斷，無月租　 ·　 流量方案另購　 ·　 線上客服支援',
  ja: 'ハードウェア買い切り・月額費用なし　 ·　 データプラン別売　 ·　 オンラインサポート',
  ko: '하드웨어 일회성 구매 · 월 구독료 없음 · 데이터 요금제 별도 구매 · 온라인 고객 지원',
  fr: 'Achat unique sans abonnement  ·  Forfaits data vendus séparément  ·  Support en ligne',
  de: 'Einmalkauf ohne Grundgebühr  ·  Datentarife separat  ·  Online-Support',
};

const TRUST_LINE_2: Copy = {
  en: 'Alipay, WeChat Pay, Apple Pay & Stripe  ·  3-day delivery in Mainland China, 7–15 days worldwide',
  hans: '支持支付宝、微信支付、Apple Pay 和 Stripe　 ·　 大陆 3 天内送达，海外 7–15 天',
  hant: '支援支付寶、微信支付、Apple Pay 與 Stripe　 ·　 大陸 3 天內送達，海外 7–15 天',
  ja: 'Alipay・WeChat Pay・Apple Pay・Stripe 対応　 ·　 中国本土 3 日以内、海外 7〜15 日配送',
  ko: 'Alipay·WeChat Pay·Apple Pay·Stripe 지원 · 중국 본토 3일 이내, 해외 7~15일 배송',
  fr: 'Alipay, WeChat Pay, Apple Pay et Stripe  ·  Livraison 3 j Chine, 7–15 j international',
  de: 'Alipay, WeChat Pay, Apple Pay & Stripe  ·  3 Tage Festlandchina, 7–15 Tage weltweit',
};

const PRICE_NOTE: Copy = {
  en: 'One-time buy · No monthly fee',
  hans: '一次买断 · 终身复用无月租',
  hant: '一次買斷 · 終身複用無月租',
  ja: '買い切り · 月額費用なし',
  ko: '일회성 구매 · 월 구독료 없음',
  fr: 'Achat unique · Sans abonnement',
  de: 'Einmalkauf · Keine Grundgebühr',
};

const TABLE_TITLE: Copy = { en: 'The two cards, side by side', hans: '两张卡并排看', hant: '兩張卡並排看', ja: '2 枚のカードを並べて比較', ko: '두 카드 나란히 비교', fr: 'Les deux cartes, côte à côte', de: 'Die beiden Karten im Vergleich' };
const COMPARE: Array<{ label: Copy; 'plug-in': Copy; bluetooth: Copy }> = [
  {
    label: { en: 'How it connects', hans: '怎么连接', hant: '怎麼連接', ja: '接続方法', ko: '연결 방식', fr: 'Connexion', de: 'Verbindung' },
    'plug-in': { en: 'Insert it into the SIM tray', hans: '插进手机 SIM 卡槽（支持直写的安卓机）', hant: '插進手機 SIM 卡槽（支援直寫的 Android 手機）', ja: 'SIM トレイに差し込む', ko: 'SIM 트레이에 꽂음', fr: 'À insérer dans le tiroir SIM', de: 'In den SIM-Schacht einstecken' },
    bluetooth: { en: 'Bluetooth to your phone', hans: '插卡使用，并通过蓝牙连 App 切卡（含国行 iPhone）', hant: '插卡使用，並透過藍牙連 App 切卡（含 iPhone）', ja: 'スマートフォンと Bluetooth 接続', ko: '휴대폰과 블루투스 연결', fr: 'Bluetooth vers votre téléphone', de: 'Bluetooth zum Telefon' },
  },
  {
    label: { en: 'eSIM profiles', hans: 'eSIM 配置文件', hant: 'eSIM 設定檔', ja: 'eSIM プロファイル', ko: 'eSIM 프로필', fr: 'Profils eSIM', de: 'eSIM-Profile' },
    'plug-in': { en: 'Written to the card from the app', hans: '从 App 写入卡中', hant: '從 App 寫入卡中', ja: 'アプリからカードに書き込み', ko: '앱에서 카드로 작성', fr: 'Écrits sur la carte depuis l’app', de: 'Aus der App auf die Karte geschrieben' },
    bluetooth: { en: 'Several on one card, switched in the app', hans: '一张卡上带多个，在 App 里切换', hant: '一張卡上帶多個，在 App 裡切換', ja: '1 枚に複数。アプリで切り替え', ko: '한 카드에 여러 개, 앱에서 전환', fr: 'Plusieurs sur une carte, changés dans l’app', de: 'Mehrere auf einer Karte, in der App gewechselt' },
  },
  {
    label: { en: 'Bluetooth pairing', hans: '蓝牙配对', hant: '藍牙配對', ja: 'Bluetooth のペアリング', ko: '블루투스 페어링', fr: 'Jumelage Bluetooth', de: 'Bluetooth-Pairing' },
    'plug-in': { en: 'Not needed', hans: '不需要', hant: '不需要', ja: '不要', ko: '불필요', fr: 'Pas nécessaire', de: 'Nicht nötig' },
    bluetooth: { en: 'Needed once', hans: '配对一次', hant: '配對一次', ja: '初回のみ必要', ko: '한 번만 하면 됨', fr: 'Nécessaire une fois', de: 'Einmal nötig' },
  },
  {
    label: { en: 'Standard eSIM QR', hans: '第三方 eSIM', hant: '第三方 eSIM', ja: '他社標準 eSIM', ko: '타사 표준 eSIM', fr: 'QR eSIM standard', de: 'Standard-eSIM-QR' },
    'plug-in': { en: 'BOKMOO mall & any standard third-party eSIM', hans: '支持 BOKMOO 商城及任意第三方标准 eSIM', hant: '支援 BOKMOO 商城及任意第三方標準 eSIM', ja: 'BOKMOO モール・他社標準 eSIM に対応', ko: 'BOKMOO 몰 및 모든 표준 eSIM 지원', fr: 'Boutique BOKMOO et toute eSIM standard', de: 'BOKMOO-Shop & jede Standard-eSIM' },
    bluetooth: { en: 'BOKMOO mall & any standard third-party eSIM', hans: '支持 BOKMOO 商城及任意第三方标准 eSIM', hant: '支援 BOKMOO 商城及任意第三方標準 eSIM', ja: 'BOKMOO モール・他社標準 eSIM に対応', ko: 'BOKMOO 몰 및 모든 표준 eSIM 지원', fr: 'Boutique BOKMOO et toute eSIM standard', de: 'BOKMOO-Shop & jede Standard-eSIM' },
  },
  {
    label: { en: 'Best for', hans: '适合', hant: '適合', ja: '向いている人', ko: '이런 분께', fr: 'Idéal pour', de: 'Gut für' },
    'plug-in': { en: 'A second number or a backup', hans: '第二个号码，或留一份备份', hant: '第二個門號，或保留一份備份', ja: '2 番目の回線やバックアップ', ko: '두 번째 회선이나 백업', fr: 'Un second numéro ou une sauvegarde', de: 'Eine zweite Nummer oder ein Ersatz' },
    bluetooth: { en: 'Several lines on one card', hans: '一张卡上放多条线路', hant: '一張卡上放多條線路', ja: '1 枚に複数の回線', ko: '한 카드에 여러 회선', fr: 'Plusieurs lignes sur une carte', de: 'Mehrere Anschlüsse auf einer Karte' },
  },
];

const MALL: Copy = { en: 'Need data plans? Visit the eSIM mall', hans: '需要流量套餐？去 eSIM 商城', hant: '需要流量方案？去 eSIM 商城', ja: 'データプランは eSIM モールへ', ko: '데이터 요금제는 eSIM 몰에서', fr: 'Des forfaits data ? Direction la boutique eSIM', de: 'Datentarife nötig? Zum eSIM-Shop' };
const ORDER: Copy = { en: 'Order now', hans: '立即下单', hant: '立即下單', ja: '今すぐ注文', ko: '지금 주문', fr: 'Commander', de: 'Jetzt bestellen' };
const ADDING: Copy = { en: 'Adding…', hans: '加入中…', hant: '加入中…', ja: '追加中…', ko: '추가 중…', fr: 'Ajout…', de: 'Wird hinzugefügt…' };
const DETAILS: Copy = { en: 'Details', hans: '了解详情', hant: '了解詳情', ja: '詳細を見る', ko: '자세히 보기', fr: 'Détails', de: 'Details' };
const UNAVAILABLE: Copy = { en: 'The cards are unavailable right now. See the catalog', hans: '卡片暂时无法获取。去看商品目录', hant: '卡片暫時無法取得。去看商品目錄', ja: 'カードを現在読み込めません。カタログを見る', ko: '지금은 카드를 불러올 수 없습니다. 카탈로그 보기', fr: 'Les cartes sont indisponibles pour le moment. Voir le catalogue', de: 'Die Karten sind gerade nicht verfügbar. Zum Katalog' };

const MALL_URL = 'https://esim.bokmoo.com';

function CheckIcon() {
  return (
    <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.4" viewBox="0 0 24 24">
      <path d="M5 12l5 5L20 7" />
    </svg>
  );
}

/** The plug-in card first, the Bluetooth card second on desktop; mobile CSS elevates Bluetooth first. */
function rankOf(product: Product): number {
  const kind = cardKindOf(product);
  return kind === 'plug-in' ? 0 : kind === 'bluetooth' ? 1 : 2;
}

const COUNTRY_NAME_TO_CODE: Record<string, string> = {
  japan: 'JP',
  korea: 'KR',
  'south korea': 'KR',
  'hong kong': 'HK',
  macao: 'HK',
  macau: 'HK',
  singapore: 'SG',
  'united states': 'US',
  usa: 'US',
  europe: 'EU',
};

function extractDestinationMinPrices(items: BokmooApiProduct[]): Record<string, number> {
  const minPrices: Record<string, number> = {};
  const record = (code: string, price: number) => {
    if (!code) return;
    const prev = minPrices[code];
    if (prev === undefined || price < prev) {
      minPrices[code] = price;
    }
  };

  for (const item of items) {
    if (item.productKind !== 'digital') continue;
    const price = Number(item.price);
    if (!Number.isFinite(price) || price <= 0) continue;

    const esim = item.typeData?.esim;
    const dests = Array.isArray(esim?.destinations)
      ? esim.destinations.map((code) => String(code).trim().toUpperCase()).filter(Boolean)
      : [];

    for (const code of dests) {
      record(code, price);
    }
    if (dests.includes('MO')) {
      record('HK', price);
    }
    if (
      (dests.length >= 6 && dests.includes('FR') && dests.includes('DE'))
      || /(?:^|[-_])eu(?:[-_]|$)/i.test(item.id)
      || /(?:^|[-_])eu(?:[-_]|$)/i.test(item.slug ?? '')
    ) {
      record('EU', price);
    }

    for (const field of [esim?.country, esim?.region]) {
      if (!field) continue;
      const mapped = COUNTRY_NAME_TO_CODE[String(field).trim().toLowerCase()];
      if (mapped) record(mapped, price);
    }
  }

  return minPrices;
}

export interface HardwareSectionProps extends HomePageProps {
  onDestinationPrices?: (prices: Record<string, number>) => void;
}

/**
 * Stitch Obsidian Aurum hardware showcase:
 * - Desktop: gallery-open dual architectural 3D plinths (cold brushed silver vs warm champagne gold),
 *   centered pill badge, title, concise 2-line spec, large live SalePrice, centered CTA, and Atelier centered comparison table.
 * - Mobile: flagship Smart eSIM card elevated first on gold plinth inside refined card frame,
 *   Basic card second on silver plinth.
 */
export const HardwareSection = React.memo(function HardwareSection({ locale, config, onNavigate, onAddToCart, onDestinationPrices }: HardwareSectionProps) {
  const t = (copy: Copy) => pickCopy(locale, copy);
  const apiBaseUrl = resolveBokmooSiteConfig(config, locale).apiBaseUrl;
  const sales = useActiveSales(locale);
  const [cards, setCards] = React.useState<Product[]>([]);
  const [state, setState] = React.useState<'loading' | 'ready' | 'empty'>('loading');
  const [adding, setAdding] = React.useState<string | null>(null);
  const alive = React.useRef(true);
  const onDestinationPricesRef = React.useRef(onDestinationPrices);
  onDestinationPricesRef.current = onDestinationPrices;

  React.useEffect(() => {
    alive.current = true;
    let current = true;
    (async () => {
      try {
        const response = await getBokmooCatalog({ baseUrl: apiBaseUrl }, { locale: locale || 'en' });
        if (!current) return;
        const goods = response.items
          .filter((item) => item.productKind === 'goods')
          .map((item) => normalizeProductForTheme(mapBokmooApiProductToThemeProduct(item as BokmooApiProduct)));
        goods.sort((a, b) => rankOf(a) - rankOf(b));
        setCards(goods);
        setState(goods.length ? 'ready' : 'empty');
        onDestinationPricesRef.current?.(extractDestinationMinPrices(response.items as BokmooApiProduct[]));
      } catch {
        if (!current) return;
        setCards([]);
        setState('empty');
      }
    })();
    return () => {
      current = false;
      alive.current = false;
    };
  }, [apiBaseUrl, locale]);

  const order = async (product: Product) => {
    if (!onAddToCart) {
      onNavigate?.(`/products/${product.id}`);
      return;
    }
    setAdding(product.id);
    try {
      await onAddToCart(product.id);
    } catch {
      // storefront handles error toast
    } finally {
      if (alive.current) setAdding(null);
    }
  };

  const plugIn = cards.find((product) => cardKindOf(product) === 'plug-in');
  const bluetooth = cards.find((product) => cardKindOf(product) === 'bluetooth');

  return (
    <section className="bokmoo-hardware" data-purpose="hardware" id={HARDWARE_SECTION_ID}>
      <div className="bokmoo-hardware-head">
        <span className="bokmoo-section-kicker">{t(KICKER)}</span>
        <h2 className="bokmoo-hardware-title">{t(TITLE)}</h2>
        <p className="bokmoo-hardware-lead">{t(LEAD)}</p>
      </div>

      {state === 'empty' ? (
        <p className="bokmoo-hardware-fallback">
          {t(UNAVAILABLE)}{' '}
          <a
            href="/products"
            onClick={(event) => {
              event.preventDefault();
              onNavigate?.('/products');
            }}
          >
            →
          </a>
        </p>
      ) : (
        <div className="bokmoo-hardware-grid" data-purpose="hardware-cards" data-state={state}>
          {state === 'loading'
            ? [0, 1].map((index) => (
                <article className="bokmoo-hardware-card" data-purpose="hardware-card" data-state="loading" key={index}>
                  <div className="bokmoo-hardware-stage" />
                  <div className="bokmoo-hardware-body">
                    <h3 className="bokmoo-hardware-name"> </h3>
                    <p className="bokmoo-hardware-sub"> </p>
                  </div>
                </article>
              ))
            : cards.map((product) => {
                const kind = cardKindOf(product);
                const name = cardName(product, locale) ?? displayProductTitle(product.name);
                const image = kind ? null : resolveBokmooMediaUrl(product.images?.[0]?.url ?? null, apiBaseUrl);
                const isSmart = kind === 'bluetooth';
                const mobilePoints = kind ? MOBILE_POINTS[kind] : [];
                return (
                  <article className="bokmoo-hardware-card" data-kind={kind ?? 'other'} data-product-id={product.id} data-purpose="hardware-card" key={product.id}>
                    <div className="bokmoo-hardware-stage">
                      {kind ? (
                        <CardOnPlinth className="bokmoo-hardware-plinth" kind={kind} />
                      ) : image ? (
                        <img alt="" className="bokmoo-hardware-picture" decoding="async" draggable={false} src={image} />
                      ) : null}
                    </div>
                    <div className="bokmoo-hardware-body">
                      {kind ? (
                        <div className="bokmoo-hardware-tags">
                          <span className={isSmart ? 'bokmoo-hardware-rec' : 'bokmoo-hardware-std'}>
                            {isSmart ? t(RECOMMENDED) : t(STANDARD_BADGE)}
                          </span>
                        </div>
                      ) : null}
                      <h3 className="bokmoo-hardware-name">{name}</h3>
                      {kind ? (
                        <div className="bokmoo-hardware-subs">
                          <p className="bokmoo-hardware-sub">{t(CARD_SUB_LINE_1[kind])}</p>
                          <p className="bokmoo-hardware-sub">{t(CARD_SUB_LINE_2[kind])}</p>
                        </div>
                      ) : null}
                      {mobilePoints.length ? (
                        <ul className="bokmoo-hardware-mobile-points">
                          {mobilePoints.map((point) => (
                            <li key={point.en}>
                              <CheckIcon />
                              <span>{t(point)}</span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      <div className="bokmoo-hardware-buy">
                        <div className="bokmoo-hardware-price-wrap">
                          <span className="bokmoo-hardware-price">
                            <SalePrice sale={saleFor(sales, product.id)} unitPrice={Number(Number.isFinite(Number(product.price)) ? Number(product.price) : 0)} />
                          </span>
                          <span className="bokmoo-hardware-price-note">{t(PRICE_NOTE)}</span>
                        </div>
                        <button
                          aria-label={`${t(ORDER)}: ${name}`}
                          className="bokmoo-hardware-order"
                          data-variant={isSmart ? 'primary' : 'secondary'}
                          disabled={adding === product.id}
                          onClick={() => void order(product)}
                          type="button"
                        >
                          <span>{adding === product.id ? t(ADDING) : t(ORDER)}</span>
                          {isSmart ? <span aria-hidden="true">→</span> : null}
                        </button>
                      </div>
                      <a
                        className="bokmoo-hardware-detail"
                        href={`/${locale || 'en'}/products/${product.id}`}
                        onClick={(event) => {
                          event.preventDefault();
                          onNavigate?.(`/products/${product.id}`);
                        }}
                      >
                        {t(DETAILS)} ›
                      </a>
                    </div>
                  </article>
                );
              })}
        </div>
      )}

      {/* Centered understated Stitch trust strip */}
      <div className="bokmoo-hardware-trust" data-purpose="hardware-trust">
        <p>{t(TRUST_LINE_1)}</p>
        <p>{t(TRUST_LINE_2)}</p>
      </div>

      {/* Atelier centered side-by-side comparison table */}
      {plugIn && bluetooth ? (
        <div className="bokmoo-hardware-table-wrap" id="hardware-compare">
          <table className="bokmoo-hardware-table" data-purpose="hardware-table">
            <caption>{t(TABLE_TITLE)}</caption>
            <thead>
              <tr>
                <th scope="col">{cardName(plugIn, locale) ?? displayProductTitle(plugIn.name)}</th>
                <th scope="col" className="bokmoo-compare-smart-col">{cardName(bluetooth, locale) ?? displayProductTitle(bluetooth.name)}</th>
              </tr>
            </thead>
            <tbody>
              {COMPARE.map((row) => (
                <React.Fragment key={row.label.en}>
                  <tr className="bokmoo-compare-label-row">
                    <th colSpan={2} scope="colgroup">{t(row.label)}</th>
                  </tr>
                  <tr className="bokmoo-compare-val-row">
                    <td>{t(row['plug-in'])}</td>
                    <td>{t(row.bluetooth)}</td>
                  </tr>
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <p className="bokmoo-hardware-mall">
        <a href={MALL_URL} rel="noopener noreferrer" target="_blank">
          {t(MALL)} →
        </a>
      </p>
    </section>
  );
});
