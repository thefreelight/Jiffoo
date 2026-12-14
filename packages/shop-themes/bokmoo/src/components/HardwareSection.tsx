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
import { cardDescription, cardKindOf, cardLead, cardName, type CardKind } from '../lib/card-copy';
import { HARDWARE_SECTION_ID } from '../lib/hardware';
import { CardOnPodium } from './CardArt';
import { saleFor, useActiveSales } from '../lib/sale';
import { pickCopy, resolveBokmooSiteConfig } from '../site';
import { SalePrice } from './SalePrice';

type Copy = { en: string; hans: string; hant: string; ja?: string; ko?: string; fr?: string; de?: string };

const BADGE: Copy = { en: 'Hardware & Devices', hans: '硬件与设备', hant: '硬體與裝置', ja: 'ハードウェア', ko: '하드웨어', fr: 'Matériel', de: 'Hardware' };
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
  en: 'Two physical eSIM cards. Pick one and order it directly; travel data plans are available anytime in the eSIM mall.',
  hans: '两款实体 eSIM 卡，选好直接下单；卡内使用的流量套餐随时可在 eSIM 商城按需选购。',
  hant: '兩款實體 eSIM 卡，選好直接下單；卡內使用的流量方案隨時可在 eSIM 商城按需選購。',
  ja: '2 種類の物理 eSIM カード。1 枚選んでそのまま注文でき、データプランは eSIM モールでいつでも購入できます。',
  ko: '두 종류의 물리 eSIM 카드. 원하는 카드를 바로 주문하고, 데이터 요금제는 eSIM 몰에서 언제든 구매하세요.',
  fr: 'Deux cartes eSIM physiques. Choisissez la vôtre et commandez-la directement ; les forfaits data sont disponibles à tout moment sur la boutique eSIM.',
  de: 'Zwei physische eSIM-Karten. Wählen Sie eine und bestellen Sie direkt; Datentarife gibt es jederzeit im eSIM-Shop.',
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
  hans: '推荐 · 国行 iPhone 适用',
  hant: '推薦 · iPhone / Android 適用',
  ja: 'おすすめ · iPhone・Android対応',
  ko: '추천 · iPhone·Android 지원',
  fr: 'Recommandé · iPhone & Android',
  de: 'Empfohlen · iPhone & Android',
};

const TRUST_ITEMS: Copy[] = [
  {
    en: 'Alipay · WeChat Pay · Apple Pay · Stripe',
    hans: '支持支付宝 · 微信支付 · Apple Pay · Stripe',
    hant: '支援支付寶 · 微信支付 · Apple Pay · Stripe',
    ja: 'Alipay・WeChat Pay・Apple Pay・Stripe 対応',
    ko: 'Alipay · WeChat Pay · Apple Pay · Stripe 지원',
    fr: 'Alipay · WeChat Pay · Apple Pay · Stripe',
    de: 'Alipay · WeChat Pay · Apple Pay · Stripe',
  },
  {
    en: '3-day delivery in Mainland China · 7–15 days worldwide',
    hans: '大陆 3 天内送达 · 海外 7–15 天',
    hant: '中國大陸 3 天內送達 · 海外 7–15 天',
    ja: '中国本土 3 日以内 · 海外 7〜15 日配送',
    ko: '중국 본토 3일 이내 · 해외 7~15일 배송',
    fr: 'Livraison : 3 j Chine continentale · 7–15 j international',
    de: 'Lieferung: 3 Tage Festlandchina · 7–15 Tage weltweit',
  },
  {
    en: 'Open eSIM: works with any standard eSIM QR',
    hans: '不锁平台：支持任意标准 eSIM 二维码',
    hant: '不鎖平台：支援任意標準 eSIM QR Code',
    ja: 'オープン eSIM：標準 eSIM QR コードに幅広く対応',
    ko: '오픈 eSIM: 모든 표준 eSIM QR 코드 지원',
    fr: 'eSIM ouverte : compatible avec tout QR code eSIM standard',
    de: 'Offene eSIM: funktioniert mit jedem Standard-eSIM-QR',
  },
  {
    en: '190+ destinations · Dedicated support',
    hans: '覆盖 190+ 国家与地区 · 在线客服支持',
    hant: '覆蓋 190+ 國家與地區 · 線上客服支援',
    ja: '190 以上の国・地域に対応 · サポート完備',
    ko: '190+ 국가·지역 지원 · 전담 고객 지원',
    fr: '190+ destinations · Support dédié',
    de: '190+ Reiseziele · Persönlicher Support',
  },
];

const COMPAT_NOTE: Record<CardKind, Copy> = {
  'plug-in': {
    en: 'For Android phones with direct eSIM write (iPhone users: choose Smart eSIM Card)',
    hans: '适用设备：支持直写的安卓手机（国行 iPhone 请选右侧智能 eSIM 卡）',
    hant: '適用裝置：支援直寫的 Android 手機（iPhone 請選右側智慧 eSIM 卡）',
    ja: '対応端末：直接書き込み対応 Android（iPhone は右のスマート eSIM カード）',
    ko: '지원 기기: 직접 쓰기 지원 Android (iPhone은 오른쪽 스마트 eSIM 카드 선택)',
    fr: 'Appareils : Android à écriture directe (iPhone : choisissez la Carte eSIM intelligente)',
    de: 'Geräte: Android mit direktem Schreiben (iPhone: Smart eSIM-Karte rechts wählen)',
  },
  bluetooth: {
    en: 'For iPhone (incl. China mainland) & Android · Works with any standard eSIM QR',
    hans: '适用设备：国行 / 海外 iPhone 及全部安卓机 · 支持任意标准 eSIM 二维码',
    hant: '適用裝置：iPhone 及全系列 Android · 支援任意標準 eSIM QR Code',
    ja: '対応端末：iPhone・全 Android · 標準 eSIM QR コードに対応',
    ko: '지원 기기: iPhone 및 모든 Android · 표준 eSIM QR 코드 지원',
    fr: 'Appareils : iPhone et tout Android · Compatible tout QR code eSIM standard',
    de: 'Geräte: iPhone & alle Android · Kompatibel mit jedem Standard-eSIM-QR',
  },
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

const KIND_LABEL: Record<CardKind, Copy> = {
  'plug-in': { en: 'Plug-in eSIM card', hans: '即插即用 eSIM 卡', hant: '即插即用 eSIM 卡', ja: '差し込み式 eSIM カード', ko: '꽂는 방식 eSIM 카드', fr: 'Carte eSIM à insérer', de: 'eSIM-Karte zum Einstecken' },
  bluetooth: { en: 'Bluetooth eSIM card', hans: '蓝牙 eSIM 卡', hant: '藍牙 eSIM 卡', ja: 'Bluetooth eSIM カード', ko: '블루투스 eSIM 카드', fr: 'Carte eSIM Bluetooth', de: 'Bluetooth-eSIM-Karte' },
};

/** What each card does, in the words of its own catalog description — nothing the cards do not say about themselves. */
const POINTS: Record<CardKind, Copy[]> = {
  'plug-in': [
    { en: 'Writes eSIM profiles straight from the BOKMOO app', hans: '用 BOKMOO App 直接把 eSIM 配置文件写入卡中', hant: '用 BOKMOO App 直接把 eSIM 設定檔寫入卡中', ja: 'BOKMOO アプリから eSIM プロファイルを直接書き込み', ko: 'BOKMOO 앱에서 eSIM 프로필을 카드에 바로 작성', fr: 'Écrit les profils eSIM directement depuis l’app BOKMOO', de: 'Schreibt eSIM-Profile direkt aus der BOKMOO-App' },
    { en: 'Works with BOKMOO mall and any standard third-party eSIM QR', hans: '不锁平台：支持 BOKMOO 商城及任意第三方标准 eSIM 二维码', hant: '不鎖平台：支援 BOKMOO 商城及任意第三方標準 eSIM QR Code', ja: 'BOKMOO モールに加え、他社キャリアの標準 eSIM QR にも対応', ko: 'BOKMOO 몰은 물론 타사 표준 eSIM QR 코드도 자유롭게 사용', fr: 'Compatible boutique BOKMOO et tout QR code eSIM standard tiers', de: 'Funktioniert mit dem BOKMOO-Shop und jedem Standard-eSIM-QR' },
    { en: 'A second number, or a backup for your main eSIM', hans: '带上第二个号码，或为主 eSIM 留一份备份', hant: '帶上第二個門號，或為主要 eSIM 保留一份備份', ja: '2 番目の回線として、またはメイン eSIM のバックアップとして', ko: '두 번째 회선으로, 또는 주 eSIM의 백업으로', fr: 'Un second numéro, ou une sauvegarde de votre eSIM principale', de: 'Eine zweite Nummer oder ein Ersatz für Ihre Haupt-eSIM' },
    { en: 'No Bluetooth pairing needed', hans: '无需蓝牙配对', hant: '無需藍牙配對', ja: 'Bluetooth のペアリングは不要', ko: '블루투스 페어링 불필요', fr: 'Aucun jumelage Bluetooth nécessaire', de: 'Kein Bluetooth-Pairing nötig' },
  ],
  bluetooth: [
    { en: 'Manages several eSIM profiles wirelessly in the BOKMOO app', hans: '在 BOKMOO App 里无线管理多个 eSIM 配置文件', hant: '在 BOKMOO App 裡無線管理多個 eSIM 設定檔', ja: 'BOKMOO アプリで複数の eSIM プロファイルをワイヤレス管理', ko: 'BOKMOO 앱에서 여러 eSIM 프로필을 무선으로 관리', fr: 'Gère plusieurs profils eSIM sans fil dans l’app BOKMOO', de: 'Verwaltet mehrere eSIM-Profile drahtlos in der BOKMOO-App' },
    { en: 'Works with BOKMOO mall and any standard third-party eSIM QR', hans: '不锁平台：支持 BOKMOO 商城及任意第三方标准 eSIM 二维码', hant: '不鎖平台：支援 BOKMOO 商城及任意第三方標準 eSIM QR Code', ja: 'BOKMOO モールに加え、他社キャリアの標準 eSIM QR にも対応', ko: 'BOKMOO 몰은 물론 타사 표준 eSIM QR 코드도 자유롭게 사용', fr: 'Compatible boutique BOKMOO et tout QR code eSIM standard tiers', de: 'Funktioniert mit dem BOKMOO-Shop und jedem Standard-eSIM-QR' },
    { en: 'Switch profiles in seconds, no tray tools', hans: '几秒内切换配置文件，无需取卡针', hant: '幾秒內切換設定檔，無需退卡針', ja: '数秒でプロファイルを切り替え。ピンは不要', ko: '몇 초 만에 프로필 전환, 핀 도구 불필요', fr: 'Changez de profil en quelques secondes, sans outil d’éjection', de: 'Profile in Sekunden wechseln, ohne Simnad' },
    { en: 'Keep travel, work and personal lines apart', hans: '旅行、工作和个人号码分开使用', hant: '旅行、工作和個人門號分開使用', ja: '旅行・仕事・個人用の回線を切り分け', ko: '여행·업무·개인 회선을 구분해 사용', fr: 'Séparez les lignes voyage, travail et personnel', de: 'Reise-, Arbeits- und Privatanschluss getrennt halten' },
  ],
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

function ArrowIcon() {
  return (
    <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" viewBox="0 0 24 24">
      <path d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}

/** The plug-in card first, the Bluetooth card second, as the home page sets them side by side; other cards after. */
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
 * The two BOKMOO cards on the home page, each drawn on its podium (black for the Bluetooth card, white for the
 * plug-in card — the two look alike from the front), with its price and a way to order it, and the table
 * that sets them side by side. "Get BOKMOO" brings this section into view. With `onAddToCart` (the storefront
 * hands one over since 2026-12) an order adds the card and goes straight to checkout; without it, the button
 * opens the card's page, where the order is a step away.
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

  // Depends on plain values only: the store hands down a new config object on every render.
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
      // the store says why (it shows the message); staying on the page lets the visitor try again
    } finally {
      if (alive.current) setAdding(null);
    }
  };

  const plugIn = cards.find((product) => cardKindOf(product) === 'plug-in');
  const bluetooth = cards.find((product) => cardKindOf(product) === 'bluetooth');

  return (
    <section className="bokmoo-hardware" data-purpose="hardware" id={HARDWARE_SECTION_ID}>
      <div className="bokmoo-hardware-head">
        <span className="bokmoo-hardware-badge">{t(BADGE)}</span>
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
                    <p className="bokmoo-hardware-summary"> </p>
                  </div>
                </article>
              ))
            : cards.map((product) => {
                const kind = cardKindOf(product);
                const name = cardName(product, locale) ?? displayProductTitle(product.name);
                const image = kind ? null : resolveBokmooMediaUrl(product.images?.[0]?.url ?? null, apiBaseUrl);
                const points = kind ? POINTS[kind] : [];
                return (
                  <article className="bokmoo-hardware-card" data-purpose="hardware-card" data-kind={kind ?? 'other'} data-product-id={product.id} key={product.id}>
                    <div className="bokmoo-hardware-stage">
                      {kind ? (
                        <CardOnPodium className="bokmoo-hardware-picture" kind={kind} />
                      ) : image ? (
                        <img alt="" className="bokmoo-hardware-picture" decoding="async" draggable={false} src={image} />
                      ) : null}
                    </div>
                    <div className="bokmoo-hardware-body">
                      {kind ? (
                        <div className="bokmoo-hardware-tags">
                          <span className="bokmoo-hardware-kind">{t(KIND_LABEL[kind])}</span>
                          {kind === 'bluetooth' ? (
                            <span className="bokmoo-hardware-rec">{t(RECOMMENDED)}</span>
                          ) : (
                            <span className="bokmoo-hardware-std">{t(STANDARD_BADGE)}</span>
                          )}
                        </div>
                      ) : null}
                      <h3 className="bokmoo-hardware-name">{name}</h3>
                      <p className="bokmoo-hardware-summary">{cardLead(cardDescription(product, locale) ?? product.description)}</p>
                      {kind ? (
                        <p className="bokmoo-hardware-compat" data-kind={kind}>
                          {t(COMPAT_NOTE[kind])}
                        </p>
                      ) : null}
                      {points.length ? (
                        <ul className="bokmoo-hardware-points">
                          {points.map((point) => (
                            <li className="bokmoo-hardware-point" key={point.en}>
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
                          data-variant={kind === 'bluetooth' ? 'primary' : 'secondary'}
                          disabled={adding === product.id}
                          onClick={() => void order(product)}
                          type="button"
                        >
                          <span>{adding === product.id ? t(ADDING) : t(ORDER)}</span>
                          <ArrowIcon />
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
                        {t(DETAILS)}
                      </a>
                    </div>
                  </article>
                );
              })}
        </div>
      )}

      <ul className="bokmoo-hardware-trust" data-purpose="hardware-trust">
        {TRUST_ITEMS.map((item) => (
          <li className="bokmoo-hardware-trust-item" key={item.en}>
            <CheckIcon />
            <span>{t(item)}</span>
          </li>
        ))}
      </ul>

      {plugIn && bluetooth ? (
        <div className="bokmoo-hardware-table-wrap" id="hardware-compare">
          <table className="bokmoo-hardware-table" data-purpose="hardware-table">
            <caption>{t(TABLE_TITLE)}</caption>
            <thead>
              <tr>
                <th scope="col"> </th>
                <th scope="col">{cardName(plugIn, locale) ?? displayProductTitle(plugIn.name)}</th>
                <th scope="col">{cardName(bluetooth, locale) ?? displayProductTitle(bluetooth.name)}</th>
              </tr>
            </thead>
            <tbody>
              {COMPARE.map((row) => (
                <tr key={row.label.en}>
                  <th scope="row">{t(row.label)}</th>
                  <td>{t(row['plug-in'])}</td>
                  <td>{t(row.bluetooth)}</td>
                </tr>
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
