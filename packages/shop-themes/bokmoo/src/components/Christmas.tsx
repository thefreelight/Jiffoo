import React from 'react';
import { pickCopy } from '../site';
import { goToHardware } from '../lib/hardware';

import { useActiveSales, type Sale } from '../lib/sale';
import { BokmooApiError, promotionClaim } from '../lib/api';

function playBells(ctx: AudioContext) {
  const base = ctx.currentTime + 0.02;
  // Jingle Bells, first phrase. Two partials give each strike a bright decay.
  [0, 1, 2, 4, 5, 6, 8, 9, 10, 11, 12].forEach((beat, i) => {
    const time = base + beat * 0.21;
    const frequency = [659, 659, 659, 659, 659, 659, 659, 784, 523, 587, 659][
      i
    ];
    for (const ratio of [1, 2.01]) {
      const tone = ctx.createOscillator();
      const volume = ctx.createGain();
      tone.frequency.value = frequency * ratio;
      volume.gain.setValueAtTime(0, time);
      volume.gain.linearRampToValueAtTime(
        ratio === 1 ? 0.055 : 0.012,
        time + 0.008
      );
      volume.gain.exponentialRampToValueAtTime(0.0001, time + 0.65);
      tone.connect(volume).connect(ctx.destination);
      tone.start(time);
      tone.stop(time + 0.7);
    }
  });
}

export function Christmas({ locale }: { locale?: string }) {
  const sale = useActiveSales(locale, true).find(
    (item) =>
      item.activeNow &&
      item.requiresClaim &&
      item.slug.startsWith('claim-christmas-') &&
      item.discountType === 'percent' &&
      item.claimState !== 'used'
  );
  return sale ? (
    <ChristmasOffer key={sale.id} sale={sale} locale={locale} />
  ) : null;
}

function ChristmasOffer({ sale, locale }: { sale: Sale; locale?: string }) {
  const dialog = React.useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const locked = sale.claimState === 'locked';
  const lockedLabel = pickCopy(locale, {
    en: 'Reserved · View orders', hans: '已锁券，查看订单', hant: '已鎖券，查看訂單',
    ja: '確保中・注文を見る', ko: '예약됨 · 주문 보기', de: 'Reserviert · Bestellungen', fr: 'Réservé · Mes commandes',
  });
  const notice = pickCopy(locale, {
    en: 'Reserved for your unpaid order. Cancel or leave it unpaid for 24 hours to release the coupon. The original expiry applies.',
    hans: '待付款订单已锁券。取消订单或下单满 24 小时未付款，优惠券自动退回，原有效期不变。',
    hant: '待付款訂單已鎖券。取消訂單或下單滿 24 小時未付款，優惠券自動退回，原有效期不變。',
    ja: '未払いの注文で確保中です。キャンセル時または未払いのまま24時間後に戻ります。有効期限は変わりません。',
    ko: '미결제 주문에 예약되었습니다. 취소하거나 24시간 미결제 시 반환됩니다. 유효기간은 유지됩니다.',
    de: 'Für eine offene Bestellung reserviert. Bei Stornierung oder nach 24 Stunden ohne Zahlung wieder verfügbar. Das Ablaufdatum bleibt gleich.',
    fr: 'Réservé pour une commande en attente. Le bon est restitué en cas d’annulation ou après 24 h sans paiement. Sa date de fin reste inchangée.',
  });
  const claimed = saved || sale.claimState === 'claimed';
  const zh = locale?.startsWith('zh');
  const discount = zh
    ? (100 - sale.discountValue) / 10 + ' 折'
    : '−' + sale.discountValue + '%';
  const expiry = new Intl.DateTimeFormat(locale || 'en', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'Asia/Shanghai',
  }).format(new Date(sale.endsAt));
  async function redeem() {
    if (busy) return;
    if (locked) {
      window.location.assign('/' + (locale || 'en') + '/orders');
      return;
    }
    if (claimed) {
      dialog.current?.close();
      goToHardware();
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      const state = await promotionClaim(sale.id, true);
      setSaved(state === 'claimed');
      window.dispatchEvent(new Event('bokmoo:offer'));
      if (state !== 'claimed' && state !== 'locked') setFailed(true);
    } catch (error) {
      if (error instanceof BokmooApiError && error.status === 401) {
        try {
          sessionStorage.setItem(
            'redirectAfterLogin',
            location.pathname + '#christmas'
          );
        } catch {}
        window.location.assign('/' + (locale || 'en') + '/auth/login');
      } else setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  const [hidden, setHidden] = React.useState(false);
  const [muted, setMuted] = React.useState(false);
  const audio = React.useRef<AudioContext | null>(null);
  const next = React.useRef(0);
  const stop = React.useCallback(() => {
    const ctx = audio.current;
    audio.current = null;
    next.current = 0;
    if (ctx) void ctx.close().catch(() => {});
  }, []);
  React.useEffect(() => {
    if (location.hash === '#christmas') {
      dialog.current?.showModal();
      history.replaceState(null, '', location.pathname + location.search);
    }
    return stop;
  }, [stop]);
  const ring = async () => {
    if (muted || Date.now() < next.current || !window.AudioContext) return;
    try {
      const ctx = (audio.current ??= new window.AudioContext());
      if (ctx.state === 'suspended') await ctx.resume();
      if (
        ctx !== audio.current ||
        ctx.state !== 'running' ||
        Date.now() < next.current
      )
        return;
      next.current = Date.now() + 3500;
      playBells(ctx);
    } catch {
      stop();
    }
  };
  const hover = (e: React.PointerEvent) => {
    if (
      e.pointerType === 'mouse' &&
      (audio.current || navigator.userActivation?.hasBeenActive)
    )
      void ring();
  };
  const title = pickCopy(locale, {
    en: 'Christmas gifts',
    hans: '圣诞礼遇',
    hant: '聖誕禮遇',
    ja: 'クリスマス特典',
    ko: '크리스마스 혜택',
    fr: 'Offres de Noël',
    de: 'Weihnachtsangebote',
  });
  const view =
    sale.banner?.cta ||
    pickCopy(locale, { en: 'Claim offer', hans: '立即领券', hant: '立即領券' });
  const use = pickCopy(locale, {
    en: 'Claimed · Shop now',
    hans: '已领取，立即使用',
    hant: '已領取，立即使用',
    ja: '獲得済み・今すぐ使う',
    ko: '받기 완료 · 사용하기',
    fr: 'Utiliser mon offre',
    de: 'Jetzt einlösen',
  });
  const open = () => {
    void ring();
    dialog.current?.showModal();
  };
  const sound = pickCopy(locale, {
    en: 'Bell sound',
    hans: '圣诞铃声',
    hant: '聖誕鈴聲',
  });
  const close = pickCopy(locale, { en: 'Close', hans: '关闭', hant: '關閉' });
  return (
    <div className="bm-noel">
      <style>{`
      .bm-noel{position:relative;z-index:20;color:#ffedc1}
      .bm-noel button{cursor:pointer;min-width:40px;min-height:40px}
      .bm-noel-bar{display:flex;align-items:center;justify-content:center;background:linear-gradient(155deg,#330610,#821529 25%,#42040e 47%,#64111e 80%,#380610);border-block:1px solid #bc924c;font-size:14px}
      .bm-noel-tools{position:absolute;right:1%}
      .bm-noel-charm{position:absolute;top:100%;font-size:34px;filter:drop-shadow(0 4px 4px #0008);transform-origin:top}
      .bm-noel-charm:before{display:block;content:"";height:48px;width:1px;margin:auto;background:#d9b45b}
      .bm-noel-ball:after{content:'❄';position:absolute;left:57px;top:18px;font-size:23px;color:#edbf62}
      .bm-noel-ball{display:block;margin:auto;width:29px;height:29px;border-radius:50%;background:radial-gradient(circle at 32% 25%,#fff,#bf2036 17%,#510316 62%,#b0794a);box-shadow:27px -18px 0 -7px #e2ae48}
      .bm-noel-gift{position:fixed;bottom:calc(22px + env(safe-area-inset-bottom));right:100px;padding:0 14px;background:#610d1c;border:1px solid #d9b45b;border-radius:24px;font-size:14px}
      @media(prefers-reduced-motion:no-preference){.bm-noel-charm:hover{animation:bm-swing .6s ease-out}@keyframes bm-swing{25%{transform:rotate(12deg)}65%{transform:rotate(-8deg)}}}
      @media(max-width:680px){.bm-noel-bar{justify-content:flex-start;padding-left:10px;font-size:12px}.bm-noel-charm svg{width:34px;height:32px}.bm-noel-charm{font-size:21px}.bm-noel-charm:before{height:12px}.bm-noel-ball:after{display:none}.bm-noel-ball{width:18px;height:18px;box-shadow:none}.bm-noel-gift{right:16px;bottom:calc(100px + env(safe-area-inset-bottom));padding:0 8px}.bm-noel-gift span{display:none}}
      .bm-noel-modal{position:fixed;inset:0;margin:auto;max-height:90dvh;width:min(92vw,444px);padding:28px 26px 32px;text-align:center;border:1px solid #edbd6d;border-radius:26px;color:#fff1d2;background:radial-gradient(ellipse at 50% 0%,#a72535,transparent 56%),linear-gradient(140deg,#39020b,#741221 52%,#31040b);box-shadow:0 28px 90px #0009}
      .bm-noel-modal::backdrop{background:#03060b99;backdrop-filter:blur(4px)}
      .bm-noel-modal h2{font:700 clamp(28px,6vw,42px)/1.3 Georgia,serif;margin:8px 0 18px;color:inherit}
      .bm-noel-ticket{display:flex;align-items:center;background:linear-gradient(120deg,#fff8e4,#f6d8a3);color:#610817;border-radius:12px;padding:18px 12px;box-shadow:inset 0 0 0 4px #f8da9f,inset 0 0 0 5px #c88335}
      .bm-noel-ticket strong{font:700 clamp(34px,9vw,60px)/1.35 Georgia,serif;flex:1.3;border-right:1px dashed #9d601d;white-space:nowrap}
      .bm-noel-ticket span{flex:1;padding:0 6px;font-size:15px;font-weight:bold}
      .bm-noel-modal .bm-noel-redeem{margin:16px 0 0;width:100%;background:linear-gradient(#ffe6ad,#e3ae5d);color:#39030b;border-radius:26px;font-size:18px;font-weight:700;min-height:48px}
      @media(prefers-reduced-motion:no-preference){.bm-noel-modal[open] .bm-noel-present{animation:bm-open .42s ease-out}@keyframes bm-open{from{transform:scale(.5) rotate(-14deg)}to{transform:scale(1)}}}
      .bm-noel-bar>button{max-width:calc(100% - 90px);overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
    `}</style>
      {!hidden && (
        <div className="bm-noel-bar">
          <button onClick={open}>
            🔔 {title} · {discount} {locked ? lockedLabel : claimed ? '' : view} →
          </button>
          <div className="bm-noel-tools">
            <button
              aria-label={sound}
              aria-pressed={!muted}
              onClick={() => {
                stop();
                setMuted(!muted);
              }}
            >
              {muted ? '🔇' : '🔊'}
            </button>
            <button
              aria-label={close}
              onClick={() => {
                stop();
                setHidden(true);
              }}
            >
              ×
            </button>
          </div>
        </div>
      )}
      {!hidden &&
        [true, false].map((left) => (
          <button
            key={String(left)}
            aria-label={sound}
            className="bm-noel-charm"
            style={left ? { left: '3%' } : { right: '3%' }}
            onPointerEnter={hover}
            onClick={ring}
          >
            {left ? (
              <span className="bm-noel-ball" />
            ) : (
              <svg
                width="62"
                height="55"
                viewBox="0 0 64 56"
                aria-hidden="true"
              >
                <defs>
                  <linearGradient id="bmGold">
                    <stop stopColor="#975009" />
                    <stop offset=".4" stopColor="#ffe7a0" />
                    <stop offset=".68" stopColor="#d69837" />
                    <stop offset="1" stopColor="#794006" />
                  </linearGradient>
                </defs>
                {[-1, 1].map((dir) => (
                  <g
                    key={dir}
                    transform={`translate(${32 + dir * 10} 23) rotate(${
                      -dir * 26
                    })`}
                    fill="url(#bmGold)"
                  >
                    <circle cy="22" r="4" />
                    <path d="M-13 20Q-9 15 -9 6C-9 -8 9 -8 9 6Q9 15 13 20Z" />
                    <ellipse
                      cy="20"
                      rx="13"
                      ry="3"
                      fill="#652707"
                      stroke="#f3c468"
                    />
                  </g>
                ))}
                <path
                  d="M32 12Q7 -9 10 15Q13 22 31 14L17 30L25 27L32 15L42 29L49 31L34 14Q54 24 54 11Q54 -7 32 12Z"
                  fill="#ae0b25"
                  stroke="#e34940"
                />
                <circle cx="32" cy="13" r="5" fill="#d1212b" />
              </svg>
            )}
          </button>
        ))}
      <button
        className="bm-noel-gift"
        aria-label={title}
        onPointerEnter={hover}
        onClick={open}
      >
        <span>{title} </span>🎁
      </button>
      <dialog
        ref={dialog}
        className="bm-noel-modal"
        aria-labelledby="bm-offer-title"
      >
        <button
          style={{ position: 'absolute', right: 12, top: 10, fontSize: 24 }}
          aria-label={close}
          onClick={() => dialog.current?.close()}
        >
          ×
        </button>
        <div
          className="bm-noel-present"
          aria-hidden="true"
          style={{ fontSize: 64 }}
        >
          🎁
        </div>
        <small style={{ letterSpacing: 3, color: '#f8d685' }}>
          BOKMOO · CHRISTMAS
        </small>
        <h2 id="bm-offer-title">{title}</h2>
        <div className="bm-noel-ticket">
          <strong>{discount}</strong>
          <span>{sale.banner?.subject || 'BOKMOO'}</span>
        </div>
        <p style={{ marginTop: 18, fontSize: 14 }}>{locked ? notice : sale.banner?.body}</p>
        <p style={{ fontSize: 14 }}>
          {pickCopy(locale, {
            en: 'Valid through',
            hans: '有效期至',
            hant: '有效期至',
            ja: '有効期限',
            ko: '유효기간',
            de: 'Gültig bis',
            fr: 'Valable jusqu’au',
          })}{' '}
          {expiry} (UTC+8)
        </p>
        <button className="bm-noel-redeem" onClick={redeem} disabled={busy}>
          {busy ? '…' : locked ? lockedLabel : claimed ? use : view}
        </button>
        {failed && (
          <p role="alert">
            {pickCopy(locale, {
              en: 'Offer unavailable. Please retry.',
              hans: '暂时无法领取，请重试。',
              hant: '暫時無法領取，請重試。',
            })}
          </p>
        )}
      </dialog>
    </div>
  );
}
