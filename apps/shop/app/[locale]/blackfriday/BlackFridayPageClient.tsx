/**
 * A campaign's rules page, in the seven storefront languages, written from the promotion the store runs.
 *
 * What the page says about the sale — its name, when it runs, what it takes off, the cards on sale and
 * their prices — is read from the promotion on each request (see ./page.tsx, ./cards.ts and
 * ./campaign.ts); nothing about the sale is written here. What stays is the part every sale has in
 * common: how creator codes add to the discount, and the fine print. The catalog listing only shows
 * eSIM plans, so for the cards this page is the way in. Self-styled in the bokmoo dark-gold look.
 */

'use client';

import React from 'react';
import { useLocalizedNavigation } from '@/hooks/use-localized-navigation';
import { campaignDeal, campaignWindow, type CampaignLang } from './campaign';

type Lang = CampaignLang;
type Copy = Record<Lang, string>;

/** What the page says about a sale, built from the promotion it describes. */
export interface CampaignWords {
  /** The sale's name: the banner's title. */
  title: string;
  /** When it runs. */
  window: string;
  /** The button that jumps to the cards: the banner's call to action. */
  cta: string;
  /** The first line under "The deal": the window and the discount. */
  deal: string;
}

const COPY = {
  eyebrow: {
    en: 'Campaign', hans: '活动', hant: '活動', ja: 'キャンペーン', ko: '프로모션', fr: 'Offre', de: 'Aktion',
  },
  windowLabel: {
    en: 'Campaign window', hans: '活动时间', hant: '活動時間', ja: 'キャンペーン期間',
    ko: '프로모션 기간', fr: 'Période de l’offre', de: 'Zeitraum der Aktion',
  },
  dealTitle: {
    en: 'The deal', hans: '优惠详情', hant: '優惠詳情', ja: 'セール内容', ko: '할인 내용',
    fr: 'L’offre', de: 'Das Angebot',
  },
  deal2: {
    en: 'The discount is applied automatically at checkout. No code is needed.',
    hans: '折扣在结算时自动生效，无需优惠码。',
    hant: '折扣在結帳時自動生效，無需優惠碼。',
    ja: '割引はチェックアウト時に自動で適用されます。コードは不要です。',
    ko: '할인은 결제 시 자동으로 적용됩니다. 코드는 필요하지 않습니다.',
    fr: 'La réduction est appliquée automatiquement au paiement. Aucun code n’est nécessaire.',
    de: 'Der Rabatt wird an der Kasse automatisch abgezogen. Kein Code nötig.',
  },
  deal3: {
    en: 'There is no order limit: the sale price applies to every order placed in the window.',
    hans: '不限订单数：活动时间内的每一笔订单都享受活动价。',
    hant: '不限訂單數：活動時間內的每一筆訂單都享有活動價。',
    ja: '注文数の制限はありません。期間中のすべての注文にセール価格が適用されます。',
    ko: '주문 수 제한이 없습니다. 기간 내의 모든 주문에 세일 가격이 적용됩니다.',
    fr: 'Aucune limite de commandes : le prix soldé s’applique à chaque commande passée pendant la période.',
    de: 'Keine Bestellbegrenzung: Der Sale-Preis gilt für jede Bestellung im Aktionszeitraum.',
  },
  cardsTitle: {
    en: 'The cards on sale', hans: '参与活动的实体卡', hant: '參與活動的實體卡', ja: 'セール対象のカード',
    ko: '할인 대상 카드', fr: 'Les cartes en soldes', de: 'Die Karten im Sale',
  },
  viewCard: {
    en: 'View card', hans: '查看卡片', hant: '查看卡片', ja: 'カードを見る', ko: '카드 보기',
    fr: 'Voir la carte', de: 'Karte ansehen',
  },
  codeTitle: {
    en: 'Creator codes', hans: '创作者折扣码', hant: '創作者折扣碼', ja: 'クリエイターコード',
    ko: '크리에이터 코드', fr: 'Codes créateurs', de: 'Creator-Codes',
  },
  code1: {
    en: 'Creators in the BOKMOO affiliate program have their own promo codes. Enter one at checkout to take a further discount off the sale price — a percentage off or a fixed amount off, as set for that code.',
    hans: 'BOKMOO 联盟计划的创作者拥有自己的折扣码。结算时输入，可在活动价基础上再享优惠——按该码的设置，可能是折上折或立减。',
    hant: 'BOKMOO 聯盟計劃的創作者擁有自己的折扣碼。結帳時輸入，可在活動價基礎上再享優惠——按該碼的設定，可能是折上折或立減。',
    ja: 'BOKMOOアフィリエイトプログラムのクリエイターには、それぞれのプロモコードがあります。チェックアウト時に入力すると、セール価格からさらに割引（コードごとに設定された割合、または固定額）が適用されます。',
    ko: 'BOKMOO 제휴 프로그램의 크리에이터에게는 각자의 프로모 코드가 있습니다. 결제 시 입력하면 세일 가격에서 추가 할인(코드별로 설정된 비율 또는 고정 금액)을 받습니다.',
    fr: 'Les créateurs du programme d’affiliation BOKMOO ont leur propre code promo. Saisissez-le au paiement pour une réduction supplémentaire sur le prix soldé — un pourcentage ou un montant fixe, selon le code.',
    de: 'Creator im BOKMOO-Partnerprogramm haben eigene Promo-Codes. Geben Sie einen an der Kasse ein, um einen zusätzlichen Rabatt auf den Sale-Preis zu erhalten — prozentual oder als fester Betrag, je nach Code.',
  },
  code2: {
    en: 'During this sale a creator code applies to the two cards above and can be used on every order.',
    hans: '本次活动期间，创作者折扣码适用于上述两张实体卡，每笔订单都可使用。',
    hant: '本次活動期間，創作者折扣碼適用於上述兩張實體卡，每筆訂單都可使用。',
    ja: '本セール期間中、クリエイターコードは上記の2種類のカードに適用され、すべての注文で使えます。',
    ko: '이번 세일 기간에는 크리에이터 코드가 위 두 가지 카드에 적용되며 모든 주문에서 사용할 수 있습니다.',
    fr: 'Pendant cette vente, un code créateur s’applique aux deux cartes ci-dessus et peut être utilisé sur chaque commande.',
    de: 'Während dieser Aktion gilt ein Creator-Code für die beiden Karten oben und kann bei jeder Bestellung verwendet werden.',
  },
  fineTitle: {
    en: 'Fine print', hans: '细则', hant: '細則', ja: '注意事項', ko: '유의 사항',
    fr: 'Conditions', de: 'Kleingedrucktes',
  },
  fine1: {
    en: 'The sale starts and ends at the times above (UTC). Orders placed outside the window are charged at list price.',
    hans: '活动按上述时间（UTC）开始和结束，活动时间外的订单按原价结算。',
    hant: '活動按上述時間（UTC）開始和結束，活動時間外的訂單按原價結帳。',
    ja: 'セールは上記の時間（UTC）に開始・終了します。期間外の注文は定価での請求となります。',
    ko: '세일은 위 시간(UTC)에 시작하고 종료됩니다. 기간 외 주문은 정가로 결제됩니다.',
    fr: 'La vente commence et se termine aux heures indiquées ci-dessus (UTC). Les commandes passées en dehors de cette période sont facturées au prix normal.',
    de: 'Die Aktion beginnt und endet zu den oben genannten Zeiten (UTC). Bestellungen außerhalb des Zeitraums werden zum regulären Preis berechnet.',
  },
  fine2: {
    en: 'Prices are in US dollars. Shipping, if any, is shown at checkout.',
    hans: '价格以美元计。运费（如有）在结算页显示。',
    hant: '價格以美元計。運費（如有）在結帳頁顯示。',
    ja: '価格は米ドル建てです。送料がある場合はチェックアウト時に表示されます。',
    ko: '가격은 미국 달러 기준입니다. 배송비가 있는 경우 결제 시 표시됩니다.',
    fr: 'Les prix sont en dollars US. Les frais de livraison éventuels sont indiqués au paiement.',
    de: 'Preise in US-Dollar. Versandkosten werden, falls vorhanden, an der Kasse angezeigt.',
  },
  fine3: {
    en: 'The sale price cannot be combined with other promotions. Creator codes are the exception.',
    hans: '活动价不能与其他优惠同时使用，创作者折扣码除外。',
    hant: '活動價不能與其他優惠同時使用，創作者折扣碼除外。',
    ja: 'セール価格は他のプロモーションと併用できません（クリエイターコードを除く）。',
    ko: '세일 가격은 다른 프로모션과 중복 적용되지 않습니다. 크리에이터 코드는 예외입니다.',
    fr: 'Le prix soldé ne se cumule pas avec d’autres promotions, sauf avec les codes créateurs.',
    de: 'Der Sale-Preis ist nicht mit anderen Aktionen kombinierbar. Creator-Codes sind davon ausgenommen.',
  },
  fine4: {
    en: 'We may cancel orders that abuse the campaign, such as fraud, duplicate accounts or self-dealing.',
    hans: '滥用活动（欺诈、重复账号、自买自卖）的订单可能被取消。',
    hant: '濫用活動（欺詐、重複帳號、自買自賣）的訂單可能被取消。',
    ja: '不正、重複アカウント、自己購入などキャンペーンの悪用と判断された注文はキャンセルされる場合があります。',
    ko: '사기, 중복 계정, 자체 구매 등 프로모션을 남용한 주문은 취소될 수 있습니다.',
    fr: 'Nous pouvons annuler les commandes qui abusent de l’offre (fraude, comptes en double, auto-achat).',
    de: 'Bestellungen, die die Aktion missbrauchen (Betrug, Doppelkonten, Eigenkauf), können wir stornieren.',
  },
  fine5: {
    en: 'Questions? Write to support@bokmoo.com.',
    hans: '有疑问请联系 support@bokmoo.com。',
    hant: '有疑問請聯絡 support@bokmoo.com。',
    ja: 'ご質問は support@bokmoo.com まで。',
    ko: '문의: support@bokmoo.com',
    fr: 'Une question ? Écrivez à support@bokmoo.com.',
    de: 'Fragen? Schreiben Sie an support@bokmoo.com.',
  },
} satisfies Record<string, Copy>;

/** A card the page offers: its list price, and the price it sells at while a promotion covers it (null off a sale, or when the promotions could not be read). */
export interface CampaignCard {
  id: string;
  name: string;
  listPrice: number;
  salePrice: number | null;
}

function pick(locale: string | undefined, copy: Copy): string {
  if (locale === 'zh-Hant' || locale === 'zh-HK') return copy.hant;
  if (locale?.startsWith('zh')) return copy.hans;
  if (locale === 'ja') return copy.ja;
  if (locale === 'ko') return copy.ko;
  if (locale === 'fr') return copy.fr;
  if (locale === 'de') return copy.de;
  return copy.en;
}

function Section({ title, items, gold, muted = false }: { title: string; items: string[]; gold: string; muted?: boolean }) {
  return (
    <>
      <h2 className="text-lg font-bold" style={{ color: gold }}>{title}</h2>
      <ul className={`mt-3 space-y-2 leading-relaxed ${muted ? 'text-xs text-white/60' : 'text-sm text-white/85'}`}>
        {items.map((item) => (
          <li key={item}>• {item}</li>
        ))}
      </ul>
    </>
  );
}

export default function BlackFridayPageClient({ cards, words }: { cards: CampaignCard[]; words: CampaignWords }) {
  const nav = useLocalizedNavigation();
  const L = (copy: Copy) => pick(nav.locale, copy);
  const gold = '#d8b45a';

  return (
    <div className="min-h-screen bg-[#08070a] text-white">
      <div className="mx-auto w-full max-w-3xl px-5 pb-16 pt-12">
        <p className="text-xs font-semibold uppercase tracking-[0.3em]" style={{ color: gold }}>{L(COPY.eyebrow)}</p>
        <h1 className="mt-3 text-3xl font-black leading-tight sm:text-4xl" style={{ color: gold }}>{words.title}</h1>

        <div className="mt-5 rounded-2xl border border-white/10 bg-white/5 p-5">
          <p className="text-xs font-semibold uppercase tracking-wider text-white/60">{L(COPY.windowLabel)}</p>
          <p className="mt-1 text-lg font-bold">{words.window}</p>
          <a
            href="#bf-cards"
            className="mt-4 inline-block rounded-full px-5 py-2.5 text-sm font-bold text-[#0b0c10] transition hover:opacity-90"
            style={{ backgroundColor: gold }}
          >
            {words.cta} →
          </a>
        </div>

        <section className="mt-8" id="bf-cards">
          <h2 className="text-lg font-bold" style={{ color: gold }}>{L(COPY.cardsTitle)}</h2>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            {cards.map((card) => (
              <a
                key={card.id}
                href={nav.getHref(`/products/${card.id}`)}
                className="block rounded-2xl border p-5 transition hover:bg-white/10"
                style={{ borderColor: 'rgba(216, 180, 90, 0.4)' }}
              >
                <p className="text-base font-bold text-white">{card.name}</p>
                {card.salePrice !== null ? (
                  <p className="mt-1 text-2xl font-black" style={{ color: gold }}>
                    ${card.salePrice.toFixed(2)}
                    <s className="ml-2 text-sm font-normal text-white/50">${card.listPrice.toFixed(2)}</s>
                  </p>
                ) : (
                  <p className="mt-1 text-2xl font-black" style={{ color: gold }}>${card.listPrice.toFixed(2)}</p>
                )}
                <span className="mt-3 inline-block text-sm font-bold" style={{ color: gold }}>{L(COPY.viewCard)} →</span>
              </a>
            ))}
          </div>
        </section>

        <section className="mt-8">
          <Section title={L(COPY.dealTitle)} items={[words.deal, L(COPY.deal2), L(COPY.deal3)].filter(Boolean)} gold={gold} />
        </section>

        <section className="mt-8 rounded-2xl border border-white/10 bg-white/5 p-5">
          <Section title={L(COPY.codeTitle)} items={[L(COPY.code1), L(COPY.code2)]} gold={gold} />
        </section>

        <section className="mt-8">
          <Section
            title={L(COPY.fineTitle)}
            items={[L(COPY.fine1), L(COPY.fine2), L(COPY.fine3), L(COPY.fine4), L(COPY.fine5)]}
            gold={gold}
            muted
          />
        </section>
      </div>
    </div>
  );
}
