import React from 'react';
import { Maximize2, Minimize2, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import type { ThemeConfig } from 'shared/src/types/theme';
import { pickCopy, resolveBokmooSiteConfig, type BokmooPromoFilm } from '../site';

type Props = { locale?: string; config?: ThemeConfig };

export const PromoFilm = React.memo(function PromoFilm({ locale, config }: Props) {
  const film = resolveBokmooSiteConfig(config, locale).promoFilm;
  if (!film) return null;
  // Parent config objects are recreated often. Only replacing the film should reset playback.
  return <Player key={JSON.stringify(film)} film={film} locale={locale} />;
});

function Player({ film, locale }: { film: BokmooPromoFilm; locale?: string }) {
  const frame = React.useRef<HTMLDivElement>(null);
  const ref = React.useRef<HTMLVideoElement>(null);
  const resumeAt = React.useRef(0);
  const [playing, setPlaying] = React.useState(false);
  const [muted, setMuted] = React.useState(true);
  const [full, setFull] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const t = (en: string, hans: string, hant: string, ja: string, ko: string, fr: string, de: string) =>
    pickCopy(locale, { en, hans, hant, ja, ko, fr, de });
  const title = t(
    'BOKMOO brand film',
    'BOKMOO 品牌宣传片',
    'BOKMOO 品牌宣傳片',
    'BOKMOO 紹介動画',
    'BOKMOO 브랜드 영상',
    'Film de marque BOKMOO',
    'BOKMOO Markenfilm'
  );

  function play(video: HTMLVideoElement) {
    // If autoplay is blocked the inline play button remains available.
    void video.play()?.catch(() => {
      if (video.paused) setPlaying(false);
    });
  }

  React.useEffect(() => {
    const video = ref.current;
    if (!video) return;
    const onFull = () => setFull(document.fullscreenElement === frame.current);
    document.addEventListener('fullscreenchange', onFull);
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
    if (!saveData && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches && !video.hasAttribute('src')) {
      video.muted = true;
      video.src = window.matchMedia?.('(max-width: 768px)').matches ? film.mutedSmall : film.muted;
      video.load();
      play(video);
    }
    return () => document.removeEventListener('fullscreenchange', onFull);
  }, [film.muted, film.mutedSmall]);

  // Keep the same player and playback position when the browser denies native fullscreen.
  React.useEffect(() => {
    if (!expanded) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setExpanded(false);
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [expanded]);

  function togglePlayback() {
    const video = ref.current!;
    if (playing) return video.pause();
    if (!video.hasAttribute('src') || failed) {
      setFailed(false);
      video.src = film.sound;
      video.load();
    }
    play(video);
  }

  function toggleSound() {
    const video = ref.current!;
    const resume = playing || !video.paused || !video.hasAttribute('src');
    // The lightweight loops have no audio track. Seek the narrated cut to the same frame.
    if (muted && video.getAttribute('src') !== film.sound) {
      resumeAt.current = video.currentTime;
      video.src = film.sound;
      video.load();
    }
    video.muted = !muted;
    setMuted(video.muted);
    if (!video.muted && resume) play(video);
  }

  async function fullscreen() {
    if (expanded) return setExpanded(false);
    const video = ref.current as HTMLVideoElement & { webkitEnterFullscreen?: () => void };
    try {
      if (document.fullscreenElement === frame.current) await document.exitFullscreen();
      else if (frame.current?.requestFullscreen) await frame.current.requestFullscreen();
      else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
      else setExpanded(true);
    } catch {
      setExpanded(true);
    }
  }

  return (
    <section className="bokmoo-film" data-purpose="promo-film" aria-label={title}>
      <div className="bokmoo-film-frame" data-expanded={expanded || undefined} ref={frame}>
        <video
          className="bokmoo-film-video"
          ref={ref}
          aria-label={title}
          muted={muted}
          playsInline
          loop
          preload="auto"
          poster={film.poster}
          onPlaying={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
          onError={() => {
            setPlaying(false);
            setFailed(true);
          }}
          onLoadedMetadata={(event) => {
            if (resumeAt.current > 0) event.currentTarget.currentTime = resumeAt.current;
            resumeAt.current = 0;
          }}
        />
        <div className="bokmoo-film-controls">
          <button
            type="button"
            onClick={togglePlayback}
            aria-label={
              playing
                ? t('Pause', '暂停', '暫停', '一時停止', '일시 정지', 'Pause', 'Pause')
                : t('Play', '播放', '播放', '再生', '재생', 'Lecture', 'Abspielen')
            }
          >
            {playing ? <Pause fill="currentColor" /> : <Play fill="currentColor" />}
          </button>
          <button
            type="button"
            onClick={toggleSound}
            aria-label={
              muted
                ? t('Unmute', '开启声音', '開啟聲音', '音声をオン', '음소거 해제', 'Activer le son', 'Ton ein')
                : t('Mute', '静音', '靜音', 'ミュート', '음소거', 'Couper le son', 'Ton aus')
            }
          >
            {muted ? <VolumeX /> : <Volume2 />}
          </button>
          <button
            type="button"
            onClick={fullscreen}
            aria-label={
              full || expanded
                ? t(
                    'Exit fullscreen',
                    '退出全屏',
                    '退出全螢幕',
                    '全画面を終了',
                    '전체 화면 종료',
                    'Quitter le plein écran',
                    'Vollbild verlassen'
                  )
                : t('Fullscreen', '全屏', '全螢幕', '全画面', '전체 화면', 'Plein écran', 'Vollbild')
            }
          >
            {full || expanded ? <Minimize2 /> : <Maximize2 />}
          </button>
        </div>
      </div>
    </section>
  );
}
