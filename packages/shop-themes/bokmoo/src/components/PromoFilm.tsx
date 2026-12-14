import React from 'react';
import { Volume2, X } from 'lucide-react';
import type { ThemeConfig } from 'shared/src/types/theme';
import { pickCopy, resolveBokmooSiteConfig } from '../site';

type FilmState = 'poster' | 'loading' | 'playing' | 'sound';

/** Plays when the browser lets it; otherwise the band falls back to the poster and the button. */
function attempt(video: HTMLVideoElement, refused: () => void): void {
  let playing: Promise<void> | undefined;
  try {
    playing = typeof video.play === 'function' ? video.play() : undefined;
  } catch {
    refused();
    return;
  }
  if (playing && typeof playing.catch === 'function') playing.catch(refused);
}

/**
 * The brand film on the home page. Nothing is fetched until the band is well inside the viewport: the poster
 * is a lazy image and the video only gets its source then. It plays muted and loops — the one autoplay
 * every browser allows — and "Watch with sound" swaps in the version with the narration. A visitor who
 * asked for less motion or less data gets the poster and the button, and no autoplay.
 */
export const PromoFilm = React.memo(function PromoFilm({ locale, config }: { locale?: string; config?: ThemeConfig }) {
  // The store hands the theme a new config object on every render. The film is the same film unless one
  // of its addresses changed, so it is keyed by those: a new object every render would make the effects
  // below run again and again, and each run handed the video its source afresh, cutting off the load
  // that was under way — on the live store the film never buffered enough to start.
  const resolved = resolveBokmooSiteConfig(config, locale).promoFilm;
  const filmKey = resolved ? [resolved.poster, resolved.posterLarge, resolved.muted, resolved.mutedSmall, resolved.sound].join(' ') : '';
  const film = React.useMemo(() => resolved, [filmKey]);
  const t = (copy: { en: string; hans?: string; hant?: string; ja?: string; ko?: string; fr?: string; de?: string }) => pickCopy(locale, copy);
  const frameRef = React.useRef<HTMLDivElement | null>(null);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  // Set once the band has been near the viewport; reset only when the film itself changes
  const armed = React.useRef(false);
  const [state, setState] = React.useState<FilmState>('poster');
  // An instance that has no copy of the film in its bucket shows no band at all
  const [missing, setMissing] = React.useState(false);

  // Near the viewport: let the video be given its source
  React.useEffect(() => {
    const frame = frameRef.current;
    armed.current = false;
    if (!film || !frame) return;
    let cancelled = false;
    const arm = () => {
      if (cancelled || armed.current) return;
      armed.current = true;
      setState('loading');
    };
    if (typeof IntersectionObserver === 'undefined') {
      arm();
      return () => {
        cancelled = true;
      };
    }
    // The band must be 120px inside the viewport: on a 900px-tall screen its top edge shows at the bottom
    // of the first screen, and loading the film then would compete with the first screen for the network.
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        arm();
      },
      { rootMargin: '0px 0px -120px 0px' },
    );
    observer.observe(frame);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [film]);

  // Give the video its source and start — unless the visitor asked for less motion or less data: then
  // it is not even given the source, so that nothing downloads until they ask for the film
  React.useEffect(() => {
    const video = videoRef.current;
    if (!film || !video || state !== 'loading') return;
    const narrow = window.matchMedia?.('(max-width: 768px)').matches ?? false;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    if (reducedMotion || saveData) {
      setState('poster');
      return;
    }
    const source = narrow ? film.mutedSmall : film.muted;
    // Already holding it: giving it again would restart the load
    if (video.getAttribute('src') === source) return;
    video.src = source;
    video.load();
    // A refused autoplay (or a browser without play()) leaves the poster and the button
    attempt(video, () => setState('poster'));
  }, [film, state]);

  if (!film || missing) return null;

  const watchWithSound = () => {
    const video = videoRef.current;
    if (!video) return;
    video.src = film.sound;
    setState('sound');
    video.load();
    attempt(video, () => setState('poster'));
  };

  return (
    <section className="bokmoo-film" data-purpose="promo-film" data-state={state} aria-labelledby="bokmoo-promo-film-heading">
      <div className="bokmoo-film-head">
        <span className="bokmoo-film-eyebrow">
          {t({ en: 'Brand Film', hans: '品牌宣传片', hant: '品牌宣傳片', ja: 'ブランドムービー', ko: '브랜드 필름', fr: 'Film de marque', de: 'Markenfilm' })}
        </span>
        <h2 className="bokmoo-film-heading" id="bokmoo-promo-film-heading">
          {t({ en: 'See BOKMOO in 50 Seconds', hans: '50 秒看懂 BOKMOO', hant: '50 秒看懂 BOKMOO', ja: '50 秒でわかる BOKMOO', ko: '50초 만에 보는 BOKMOO', fr: 'Découvrez BOKMOO en 50 secondes', de: 'BOKMOO in 50 Sekunden erleben' })}
        </h2>
        <p className="bokmoo-film-lead">
          {t({
            en: 'From inserting the card to switching travel eSIM profiles over Bluetooth in the app.',
            hans: '从取出小卡插进手机，到蓝牙直连 App 切换全球 eSIM 套餐，一镜看懂。',
            hant: '從取出小卡插進手機，到藍牙直連 App 切換全球 eSIM 方案，一鏡看懂。',
            ja: 'カードの挿入から Bluetooth での eSIM 切り替えまで、アプリ操作を 1 本で紹介。',
            ko: '카드 삽입부터 블루투스 앱 전환까지, 글로벌 eSIM 사용 과정을 한눈에 확인하세요.',
            fr: 'De l’insertion de la carte au changement de profils eSIM en Bluetooth dans l’application.',
            de: 'Vom Einlegen der Karte bis zum Bluetooth-Wechsel Ihrer Reise-eSIM-Profile in der App.',
          })}
        </p>
      </div>
      <div className="bokmoo-film-frame" ref={frameRef}>
        <video
          ref={videoRef}
          className="bokmoo-film-video"
          loop={state !== 'sound'}
          muted={state !== 'sound'}
          controls={state === 'sound'}
          playsInline
          preload="none"
          aria-label={t({
            en: 'BOKMOO — One Card, One World. A 50-second film with captions.',
            hans: 'BOKMOO——一张卡，连世界。50 秒宣传片，带字幕。',
            hant: 'BOKMOO——一張卡，連世界。50 秒宣傳片，帶字幕。',
            ja: 'BOKMOO — 一枚のカードで、世界をつなぐ。字幕付きの 50 秒の紹介動画。',
            ko: 'BOKMOO — 하나의 카드, 하나의 세계. 자막이 있는 50초 영상.',
            fr: 'BOKMOO — Une carte, un monde. Un film de 50 secondes, sous-titré.',
            de: 'BOKMOO — Eine Karte, eine Welt. Ein 50-Sekunden-Film mit Untertiteln.',
          })}
          onPlaying={() => setState((current) => (current === 'loading' ? 'playing' : current))}
          onError={() => setState('poster')}
        />
        <img
          className="bokmoo-film-poster"
          src={film.poster}
          srcSet={film.posterLarge ? `${film.poster} 1280w, ${film.posterLarge} 1920w` : undefined}
          sizes="(min-width: 1152px) 1104px, (min-width: 640px) calc(100vw - 3rem), calc(100vw - 2rem)"
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setMissing(true)}
        />
        {state === 'sound' ? null : (
          <button className="bokmoo-film-sound" type="button" onClick={watchWithSound}>
            <Volume2 className="h-4 w-4" aria-hidden="true" />
            <span>{t({ en: 'Watch with sound', hans: '带声音观看', hant: '帶聲音觀看', ja: '音声ありで見る', ko: '소리 켜서 보기', fr: 'Voir avec le son', de: 'Mit Ton ansehen' })}</span>
          </button>
        )}
      </div>
    </section>
  );
});

/**
 * Cinema modal opened by the centered Hero "Watch Film 00:44" trigger.
 * Keeps the landing page unified in dark Obsidian Aurum while preserving full-resolution video playback with sound.
 */
export const PromoFilmModal = React.memo(function PromoFilmModal({
  open,
  onClose,
  locale,
  config,
}: {
  open: boolean;
  onClose: () => void;
  locale?: string;
  config?: ThemeConfig;
}) {
  const film = resolveBokmooSiteConfig(config, locale).promoFilm;
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const t = (copy: { en: string; hans?: string; hant?: string; ja?: string; ko?: string; fr?: string; de?: string }) => pickCopy(locale, copy);

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    const video = videoRef.current;
    if (video) {
      attempt(video, () => undefined);
    }
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      if (video && typeof video.pause === 'function') video.pause();
    };
  }, [open, onClose]);

  if (!open || !film) return null;

  return (
    <div
      aria-label={t({ en: 'BOKMOO product film', hans: 'BOKMOO 产品短片', hant: 'BOKMOO 產品短片', ja: 'BOKMOO 製品ムービー', ko: 'BOKMOO 제품 영상', fr: 'Film produit BOKMOO', de: 'BOKMOO Produktfilm' })}
      aria-modal="true"
      className="bokmoo-film-modal-backdrop"
      data-purpose="promo-film-modal"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      role="dialog"
    >
      <div className="bokmoo-film-modal-box">
        <div className="bokmoo-film-modal-bar">
          <span className="bokmoo-film-modal-title">
            {t({ en: 'BOKMOO · Product Film (00:44)', hans: 'BOKMOO · 产品短片（00:44）', hant: 'BOKMOO · 產品短片（00:44）', ja: 'BOKMOO · 製品ムービー（00:44）', ko: 'BOKMOO · 제품 영상 (00:44)', fr: 'BOKMOO · Film produit (00:44)', de: 'BOKMOO · Produktfilm (00:44)' })}
          </span>
          <button
            aria-label={t({ en: 'Close film', hans: '关闭短片', hant: '關閉短片', ja: '動画を閉じる', ko: '영상 닫기', fr: 'Fermer la vidéo', de: 'Video schließen' })}
            className="bokmoo-film-modal-close"
            onClick={onClose}
            type="button"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span>{t({ en: 'Close', hans: '关闭', hant: '關閉', ja: '閉じる', ko: '닫기', fr: 'Fermer', de: 'Schließen' })}</span>
          </button>
        </div>
        <video
          className="bokmoo-film-modal-video"
          controls
          playsInline
          poster={film.posterLarge || film.poster}
          ref={videoRef}
          src={film.sound}
        />
      </div>
    </div>
  );
});
