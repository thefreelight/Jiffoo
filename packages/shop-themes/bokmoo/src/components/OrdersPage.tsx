import React from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CreditCard,
  Package,
  Search,
  ShoppingBag,
  Ticket,
  Truck,
  X,
} from 'lucide-react';
import type { OrdersPageProps } from 'shared/src/types/theme';
import { cardKindOf, cardLineName } from '../lib/card-copy';
import { displayProductTitle } from '../lib/api';
import { AccountNav } from './AccountNav';
import { CardThumbnail } from './CardArt';

type Order = OrdersPageProps['orders'][number];
type Line = Order['items'][number];
const labels = {
  title: ['我的订单', '我的訂單', 'My orders', '注文履歴', '내 주문', 'Mes commandes', 'Meine Bestellungen'],
  subtitle: [
    '查看和管理你的订单',
    '查看和管理你的訂單',
    'View and manage your orders',
    '注文の確認と管理',
    '주문 확인 및 관리',
    'Consultez et gérez vos commandes',
    'Bestellungen ansehen und verwalten',
  ],
  all: ['全部', '全部', 'All', 'すべて', '전체', 'Toutes', 'Alle'],
  pending: ['待付款', '待付款', 'Unpaid', '支払い待ち', '결제 대기', 'À payer', 'Offen'],
  processing: ['待发货', '待出貨', 'Processing', '発送待ち', '배송 준비', 'En préparation', 'In Bearbeitung'],
  shipped: ['已发货', '已出貨', 'Shipped', '発送済み', '배송 중', 'Expédiées', 'Versandt'],
  completed: ['已完成', '已完成', 'Completed', '完了', '완료', 'Terminées', 'Abgeschlossen'],
  cancelled: ['已取消', '已取消', 'Cancelled', 'キャンセル済み', '취소됨', 'Annulées', 'Storniert'],
  refunded: ['已退款', '已退款', 'Refunded', '返金済み', '환불됨', 'Remboursée', 'Erstattet'],
  search: [
    '搜索订单号或商品',
    '搜尋訂單編號或商品',
    'Search order number or product',
    '注文番号・商品を検索',
    '주문 번호 또는 상품 검색',
    'Numéro ou produit',
    'Bestellnummer oder Produkt',
  ],
  number: ['订单号', '訂單編號', 'Order', '注文番号', '주문번호', 'Commande', 'Bestellung'],
  copy: [
    '复制订单号',
    '複製訂單編號',
    'Copy order number',
    '注文番号をコピー',
    '주문 번호 복사',
    'Copier le numéro',
    'Nummer kopieren',
  ],
  copied: ['已复制', '已複製', 'Copied', 'コピー済み', '복사됨', 'Copié', 'Kopiert'],
  pay: ['继续付款', '繼續付款', 'Continue payment', '支払いへ', '결제 계속', 'Payer', 'Bezahlen'],
  cancel: ['取消订单', '取消訂單', 'Cancel order', '注文をキャンセル', '주문 취소', 'Annuler', 'Stornieren'],
  track: ['查看物流', '查看物流', 'Track shipment', '配送を確認', '배송 조회', 'Suivre', 'Sendung verfolgen'],
  esim: ['查看 eSIM', '查看 eSIM', 'View eSIM', 'eSIM を表示', 'eSIM 보기', 'Voir eSIM', 'eSIM ansehen'],
  details: ['订单详情', '訂單詳情', 'Order details', '注文詳細', '주문 상세', 'Détails', 'Details'],
  empty: [
    '暂无符合条件的订单',
    '暫無符合條件的訂單',
    'No matching orders',
    '注文がありません',
    '주문이 없습니다',
    'Aucune commande',
    'Keine Bestellungen',
  ],
  loading: [
    '正在加载订单…',
    '正在載入訂單…',
    'Loading orders…',
    '読み込み中…',
    '불러오는 중…',
    'Chargement…',
    'Laden…',
  ],
  discount: ['优惠', '優惠', 'Discount', '割引', '할인', 'Remise', 'Rabatt'],
  holiday: [
    '圣诞券',
    '聖誕券',
    'Christmas coupon',
    'クリスマスクーポン',
    '크리스마스 쿠폰',
    'Bon de Noël',
    'Weihnachtsgutschein',
  ],
  code: ['推广码', '推廣碼', 'Referral', '紹介コード', '추천 코드', 'Parrainage', 'Empfehlung'],
  prev: ['上一页', '上一頁', 'Previous', '前へ', '이전', 'Précédent', 'Zurück'],
  next: ['下一页', '下一頁', 'Next', '次へ', '다음', 'Suivant', 'Weiter'],
  smart: ['蓝牙版', '藍牙版', 'Bluetooth', 'Bluetooth', '블루투스', 'Bluetooth', 'Bluetooth'],
  direct: ['直写版', '直寫版', 'Plug-in', '直接書込み', '직접 쓰기', 'Direct', 'Direkt'],
};
type Key = keyof typeof labels;
const tabs = ['all', 'pending', 'processing', 'shipped', 'completed', 'cancelled'] as const;
const groups: Record<string, Key> = {
  PENDING: 'pending',
  PAID: 'processing',
  PROCESSING: 'processing',
  SHIPPED: 'shipped',
  COMPLETED: 'completed',
  DELIVERED: 'completed',
  CANCELLED: 'cancelled',
  CANCELED: 'cancelled',
  REFUNDED: 'refunded',
};
function destination(item: Line) {
  const attrs = item.variantAttributes?.esim as { destinations?: string[]; country?: string } | undefined;
  if ((attrs?.destinations?.length ?? 0) > 1) return null;
  const planCode = /^boss-([a-z]{2})-/i.exec(item.productId)?.[1];
  const code = attrs?.destinations?.length === 1 ? attrs.destinations[0] : attrs?.country || planCode;
  return typeof code === 'string' && /^[a-z]{2}$/i.test(code) ? code.toLowerCase() : null;
}
function Thumbnail({ item }: { item: Line }) {
  const kind = cardKindOf({ id: item.productId });
  const code = destination(item);
  const [failedCode, setFailedCode] = React.useState<string | null>(null);
  if (!kind && code && code !== failedCode) {
    return (
      <img
        className="bo-order-flag"
        alt=""
        src={`/flags/${code}.svg`}
        onError={() => setFailedCode(code)}
      />
    );
  }
  return (
    <span className="bo-thumb" aria-hidden="true">
      {kind ? (
        <CardThumbnail kind={kind} />
      ) : code || item.variantAttributes?.esim || /esim/i.test(item.productName) ? (
        <CreditCard size={29} />
      ) : (
        <Package size={27} />
      )}
    </span>
  );
}
function money(value: number, currency: string, locale: string) {
  try {
    return new Intl.NumberFormat(currency === 'USD' ? 'en-US' : locale, {
      style: 'currency',
      currency: currency || 'USD',
    }).format(value);
  } catch {
    return `${currency} ${value.toFixed(2)}`;
  }
}
function formatDate(value: string) {
  const d = new Date(value);
  if (!Number.isFinite(d.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}
function OrderCard({
  order,
  locale,
  t,
  open,
  cancel,
  pay,
}: {
  order: Order;
  locale: string;
  t: (key: Key) => string;
  open: () => void;
  cancel: () => void;
  pay?: (id: string) => void;
}) {
  const [copied, setCopied] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);
  const number = order.orderNumber || order.id.slice(-8).toUpperCase();
  const group = groups[order.status.toUpperCase()];
  const pending =
    group === 'pending' &&
    order.paymentStatus === 'PENDING';
  const items = order.items || [];
  const digital = items.some(
    (item) =>
      !cardKindOf({ id: item.productId }) &&
      (item.variantAttributes?.esim || /^boss-/i.test(item.productId) || /esim/i.test(item.productName))
  );
  const track = group === 'shipped' || !!order.shipments?.length;
  const discounts = order.appliedDiscounts?.filter((row) => row.amount > 0) ?? [];
  const amount = (n: number) => money(n, order.currency, locale);
  return (
    <article className="bo-card">
      <header className="bo-meta">
        <div>
          <button type="button" onClick={open}>
            {t('number')} {number}
          </button>
          <button
            type="button"
            className="bo-copy"
            aria-label={copied ? t('copied') : t('copy')}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(number);
                setCopied(true);
              } catch {
                window.prompt(t('copy'), number);
              }
            }}
          >
            {copied ? <Check size={15} /> : <Copy size={15} />}
          </button>
          <time dateTime={order.createdAt}>{formatDate(order.createdAt)}</time>
        </div>
        <button type="button" className="bo-state" aria-label={`${t('details')} ${number} · ${group ? t(group) : order.status}`} data-state={group} onClick={open}>
          <i />
          {group ? t(group) : order.status}
          <ChevronRight size={14} />
        </button>
      </header>
      <div className="bo-body">
        <button className="bo-lines" type="button" onClick={open}>
          {items.map((item) => {
            const kind = cardKindOf({ id: item.productId });
            const variant = kind ? t(kind === 'bluetooth' ? 'smart' : 'direct') : item.variantName;
            const name = displayProductTitle(cardLineName(item, locale));
            return (
              <span className="bo-line" key={item.id}>
                <Thumbnail item={item} />
                <span>
                  <strong>{name}</strong>
                  <small>
                    {variant && variant !== name ? variant + ' · ' : ''}× {item.quantity}
                  </small>
                </span>
              </span>
            );
          })}
          {!items.length && <span>{t('details')}</span>}
        </button>
        <strong className="bo-price">{amount(Number(order.totalAmount))}</strong>
      </div>
      <footer className="bo-actions">
        <div className="bo-discounts">
          {discounts.map((row, index) => (
            <span key={index}>
              <Ticket size={16} />
              {row.kind === 'affiliate'
                ? t('code')
                : row.slug?.startsWith('claim-christmas-')
                ? t('holiday')
                : t('discount')}{' '}
              −{amount(row.amount)}
            </span>
          ))}
          {!discounts.length && Number(order.discountAmount) > 0 && (
            <span>
              <Ticket size={16} />
              {t('discount')} −{amount(Number(order.discountAmount))}
            </span>
          )}
        </div>
        <div className="bo-buttons">
          {pending && (
            <button type="button" className="bo-cancel" onClick={cancel}>
              {t('cancel')}
            </button>
          )}
          {pending && pay && order.totalAmount > 0 ? (
            <button type="button" className="bo-primary" onClick={() => pay(order.id)}>
              {t('pay')}
            </button>
          ) : track && order.shipments?.length ? (
            <button
              type="button"
              className="bo-outline"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              <Truck size={16} />
              {t('track')}
            </button>
          ) : (
            <button type="button" className="bo-outline" onClick={open}>
              {track ? t('track') : digital && group === 'completed' ? t('esim') : t('details')}
            </button>
          )}
        </div>
      </footer>
      {expanded && (
        <div className="bo-track">
          {order.shipments.map((shipment, index) => (
            <div key={shipment.id || index}>
              <Truck size={16} /> {shipment.carrierName || shipment.carrier} · {shipment.trackingNumber}{' '}
              {shipment.events?.[0]?.description}
              {/^https:\/\//i.test(shipment.trackingUrl || '') && (
                <a href={shipment.trackingUrl} target="_blank" rel="noopener noreferrer">
                  {t('track')} ↗
                </a>
              )}
            </div>
          ))}
        </div>
      )}
    </article>
  );
}

export const OrdersPage = React.memo(function OrdersPage({
  orders,
  isLoading,
  error,
  currentPage,
  totalPages,
  onPageChange,
  onOrderClick,
  onCancelOrder,
  onResumePayment,
  onFilterChange,
  onNavigate,
  locale = 'en',
}: OrdersPageProps) {
  const index = ['zh-Hans', 'zh-Hant', 'en', 'ja', 'ko', 'fr', 'de'].indexOf(locale);
  const t = (key: Key) => labels[key][index] || labels[key][2];
  const [tab, setTab] = React.useState<(typeof tabs)[number]>('all');
  const [query, setQuery] = React.useState('');
  const [searching, setSearching] = React.useState(false);
  const go = onNavigate || ((path: string) => window.location.assign('/' + locale + path));
  const visible = onFilterChange
    ? orders
    : orders.filter(
        (order) =>
          (tab === 'all' || groups[order.status.toUpperCase()] === tab) &&
          [order.orderNumber, order.id, ...order.items.map((item) => cardLineName(item, locale))]
            .join(' ')
            .toLowerCase()
            .includes(query.trim().toLowerCase())
      );
  const search = (value: string) => {
    setQuery(value);
    onFilterChange?.(tab, value);
  };
  return (
    <div className="bo-shell">
      <aside>
        <AccountNav active="orders" locale={locale} go={go} layout="sidebar" />
      </aside>
      <div className="bo-main">
        <div className="bo-mobile">
          <AccountNav active="orders" locale={locale} go={go} layout="chip" />
        </div>
        <section className="bo-hero">
          <span>
            <ShoppingBag size={30} strokeWidth={1.6} />
          </span>
          <div>
            <h1>{t('title')}</h1>
            <p>{t('subtitle')}</p>
          </div>
        </section>
        <div className="bo-filter">
          <div role="group" aria-label={t('title')}>
            {tabs.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={tab === key}
                onClick={() => {
                  setTab(key);
                  onFilterChange?.(key, query);
                }}
              >
                {t(key)}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="bo-search-toggle"
            aria-label={t('search')}
            aria-expanded={searching}
            onClick={() => {
              if (searching) search('');
              setSearching(!searching);
            }}
          >
            {searching ? <X size={19} /> : <Search size={19} />}
          </button>
        </div>
        {searching && (
          <input
            className="bo-search"
            type="search"
            aria-label={t('search')}
            autoFocus
            maxLength={120}
            placeholder={t('search')}
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                search('');
                setSearching(false);
              }
            }}
          />
        )}
        <section className="bo-list" aria-busy={isLoading}>
          {isLoading ? (
            <p role="status">{t('loading')}</p>
          ) : error ? (
            <p role="alert">{error}</p>
          ) : !visible.length ? (
            <p>{t('empty')}</p>
          ) : (
            visible.map((order) => (
              <OrderCard
                key={order.id}
                order={order}
                locale={locale}
                t={t}
                open={() => onOrderClick(order.id)}
                cancel={() => onCancelOrder(order.id)}
                pay={onResumePayment}
              />
            ))
          )}
        </section>
        {totalPages > 1 && (
          <nav className="bo-pages">
            <button
              type="button"
              aria-label={t('prev')}
              disabled={currentPage <= 1 || isLoading}
              onClick={() => onPageChange(currentPage - 1)}
            >
              <ChevronLeft />
            </button>
            {currentPage} / {totalPages}
            <button
              type="button"
              aria-label={t('next')}
              disabled={currentPage >= totalPages || isLoading}
              onClick={() => onPageChange(currentPage + 1)}
            >
              <ChevronRight />
            </button>
          </nav>
        )}
      </div>
    </div>
  );
});
