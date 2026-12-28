'use client';

import React from 'react';
type CardKind = 'bluetooth' | 'plug-in';
import { CARD_FACE, LETTERS, MARK, SITE_LINE, TAGLINE } from '../lib/card-art';

/** The podium a card stands on: black with gold rims, or white with a gold foot. */
export type PodiumTone = 'black' | 'white';

type Band = readonly [from: number, to: number, paint: 'side' | 'gold'];

/**
 * The BOKMOO card, drawn rather than photographed. Its printed face is SVG — the brand's own mark and
 * wordmark, the SIM holder, the chip and the two lines of print are all outlines (see lib/card-art.ts), so
 * the card is sharp at any size and weighs a few kilobytes instead of a picture — and it stands on its
 * podium. The two cards look alike from the front, so the podium tells them apart: the Bluetooth card takes
 * the black one with its gold rims (the home page's hero shows the same), the plug-in card the white one
 * with the gold foot. Both stand on one floor line, the white one being the lower. All of it is in one
 * 972 × 1046 box; sizes are in its units.
 */
const W = 972;
const RX = 486;
const RY = 34;
const TOP = 46;
/**
 * Centre of the podium's top. The card's foot lands behind the centre line, so the front of the top
 * surface lies in front of the card and it reads as standing on the podium, not floating over it.
 */
const CY = TOP + CARD_FACE.height + 14;
const VIEW_HEIGHT = 1046;

/** `height` is the side's height at the rim; `bands` run down the side from the rim; `drop` lowers it to the floor line. */
const PODIUMS: Record<PodiumTone, { height: number; bands: ReadonlyArray<Band>; drop: number }> = {
  black: { height: 168, bands: [[0, 18, 'side'], [18, 50, 'gold'], [50, 160, 'side'], [160, 168, 'gold']], drop: 0 },
  white: { height: 126, bands: [[0, 8, 'gold'], [8, 118, 'side'], [118, 126, 'gold']], drop: 42 },
};

/* The logo lockup as the card prints it: the mark is wider than tall by a tenth more than the brand file
   draws it, so it is stretched to match. */
const MARK_WIDTH = 113;
const MARK_STRETCH = 1.1;
const LETTERS_WIDTH = 138;
const LOCKUP_GAP = 11;
const LOCKUP_X = (CARD_FACE.width - (MARK_WIDTH + LOCKUP_GAP + LETTERS_WIDTH)) / 2;
const LOCKUP_CENTER_Y = 124.3;
const MARK_Y = 100.5;
const LETTERS_SCALE = LETTERS_WIDTH / LETTERS.width;
const LETTERS_Y = LOCKUP_CENTER_Y - (LETTERS.height * LETTERS_SCALE) / 2 - (0.5 * LETTERS_SCALE);

/** Where the lit half of the face ends; the watermark shows on the lit half only. */
const SEAM = 296;

/* The SIM holder: a groove with a punch gap in its left side and a chamfered bottom-right corner, the
   outlines of the two SIM sizes inside it, and the chip. */
const GROOVE = 'M68 347V267Q68 235 100 235H419Q451 235 451 267V447L399 499H100Q68 499 68 467V377';
const NANO = 'M136 414V292Q136 283 145 283H293Q302.5 283 302.5 292V388L279 414Z';
/**
 * The Bluetooth mark, as the card prints it: three strokes of one width — the stem, a line from the top to
 * the right point and on to the lower left, a line from the bottom to the right point and on to the upper
 * left — filled here as the outline of their union, so that its corners are the mark's own: flat at the top
 * and the bottom, cut square at the four loose ends, sharp at the two right points, with the two triangles
 * of the bows showing through. (Drawn as stroked lines it came out with a spike above and below, and — the
 * first time — with a line closing the lower left that the mark does not have.)
 */
export const BLUETOOTH_MARK =
  'M489.7 84.0L489.7 115.2L475.4 102.1L469.6 108.5L487.6 125.0L469.6 141.5L475.4 147.9L489.7 134.8L489.7 166.0L500.1 166.0L521.7 144.6L500.4 125.0L521.7 105.4L500.1 84.0ZM498.3 94.3L509.3 105.2L498.3 115.2ZM498.3 155.7L509.3 144.8L498.3 134.8Z';
/**
 * The mark's box as the path draws it (x 469.6–521.7, y 84–166), and how large it is drawn on the card: the
 * design sets it against the brand's mark beside it — on the home page's card the rune's box is 20px tall
 * where the mark is 17px (read from the design's own page: 0.05882 of the face's width against 0.04997).
 * The card had it at twice that, towering over the lockup. It is scaled about its own centre, so it stays
 * where it was, and its top comes level with the lockup's.
 */
export const BLUETOOTH_BOX = { x: 469.6, y: 84, width: 52.1, height: 82 } as const;
const MARK_HEIGHT = MARK.height * (MARK_WIDTH / MARK.width) * MARK_STRETCH;
const BLUETOOTH_SCALE = ((MARK_HEIGHT * 0.05882) / 0.04997) / BLUETOOTH_BOX.height;
const BLUETOOTH_CX = BLUETOOTH_BOX.x + BLUETOOTH_BOX.width / 2;
const BLUETOOTH_CY = BLUETOOTH_BOX.y + BLUETOOTH_BOX.height / 2;
const BLUETOOTH_TRANSFORM = `translate(${BLUETOOTH_CX} ${BLUETOOTH_CY}) scale(${BLUETOOTH_SCALE}) translate(${-BLUETOOTH_CX} ${-BLUETOOTH_CY})`;
/**
 * The chip, as the card prints it: the design's own construction, at the design's own size — a 50 × 44 pad
 * with a light inner rim, the contacts as lines that run in from the left and the right edge to a rounded
 * pad in the middle, a lead from the top and from the bottom edge, and a small cross inside the pad. Every
 * number below is the design's, read from its markup; the pad is scaled as one piece to the box the card
 * gives its chip (`CHIP`), so the box is where and as large as it always was.
 */
const CHIP = { x: 146, y: 302, width: 99.5, height: 94.5 } as const;
const CHIP_DESIGN = { width: 50, height: 44 } as const;
const CHIP_SCALE_X = CHIP.width / CHIP_DESIGN.width;
const CHIP_SCALE_Y = CHIP.height / CHIP_DESIGN.height;
// The scales are written in full: rounded, the box would come out a ten-thousandth off the one the cards gave the chip.
const CHIP_TRANSFORM = `translate(${CHIP.x} ${CHIP.y}) scale(${CHIP_SCALE_X} ${CHIP_SCALE_Y})`;
const CHIP_CONTACT_LINES = ['M 0 15 H 18 M 0 29 H 18', 'M 32 15 H 50 M 32 29 H 50'];
const CHIP_CONTACT_PAD = 'M 18 15 C 18 8 32 8 32 15 V 29 C 32 36 18 36 18 29 Z';
const CHIP_LEADS = 'M 25 0 V 10 M 25 34 V 44';
const CHIP_CROSS = 'M 21 19 L 29 25 M 29 19 L 21 25';

/** The chip's pad and its contacts, in the design's 50 × 44 units. */
function ChipContacts() {
  return (
    <>
      <rect fill="none" height="42" opacity="0.6" rx="6" stroke="#ffe89c" strokeWidth="0.6" width="48" x="1" y="1" />
      <path d={CHIP_CONTACT_LINES[0]} stroke="#694e0e" strokeWidth="1.1" />
      <path d={CHIP_CONTACT_LINES[1]} stroke="#694e0e" strokeWidth="1.1" />
      <path d={CHIP_CONTACT_PAD} fill="none" stroke="#694e0e" strokeWidth="1.1" />
      <path d={CHIP_LEADS} stroke="#694e0e" strokeWidth="1.1" />
      <path d={CHIP_CROSS} opacity="0.5" stroke="#694e0e" strokeWidth="0.8" />
    </>
  );
}

/** The strip of the cylinder's side between two offsets below the rim, front half only. */
function bandPath(from: number, to: number): string {
  return `M${W / 2 - RX} ${CY + from}V${CY + to}A${RX} ${RY} 0 0 0 ${W / 2 + RX} ${CY + to}V${CY + from}A${RX} ${RY} 0 0 1 ${W / 2 - RX} ${CY + from}Z`;
}

/** One arch of the brand's mark, blown up to a tone-on-tone watermark: `radius` is its dome's, centred on (x, y). */
function WatermarkArch({ radius, x, y, index }: { radius: number; x: number; y: number; index: 0 | 2 }) {
  const scale = radius / 256.66;
  const center = index === 0 ? 909.71 : 2232.09;
  const arch = index === 0 ? [MARK.paths[0], MARK.paths[1]] : [MARK.paths[2], MARK.paths[3]];
  const dome = arch[1];
  return (
    <g transform={`translate(${(x - center * scale).toFixed(1)} ${(y - 925.86 * scale).toFixed(1)}) scale(${scale.toFixed(4)})`}>
      <g fill="#fff" opacity="0.028">
        {arch.map((d) => (
          <path d={d} key={d.slice(0, 24)} />
        ))}
      </g>
      <path d={dome} fill="#fff" opacity="0.032" />
    </g>
  );
}

export function CardThumbnail({kind}: {kind: CardKind}) {
  const id = 'order-card-' + React.useId().replace(/[^a-z0-9]/gi, '');
  return <svg aria-hidden="true" data-kind={kind} viewBox={`0 0 ${CARD_FACE.width} ${CARD_FACE.height}`}>
    <CardFace id={id} bluetooth={kind === 'bluetooth'} />
  </svg>;
}

/** The printed face of the card, in a 560 × 796 box. `id` tells this card's gradients and clips apart from another's. */
function CardFace({ id, bluetooth }: { id: string; bluetooth: boolean }) {
  const ref = (name: string) => `url(#${id}-${name})`;
  return (
    <>
      <clipPath id={`${id}-face`}>
        <rect height={CARD_FACE.height} rx="28" width={CARD_FACE.width} />
      </clipPath>
      <clipPath id={`${id}-lit`}>
        <rect height={CARD_FACE.height} width={SEAM} />
      </clipPath>
      <linearGradient id={`${id}-sheen`} x1="0" x2="1" y1="0" y2="1">
        <stop offset="0" stopColor="#fff" stopOpacity="0.09" />
        <stop offset="0.45" stopColor="#fff" stopOpacity="0" />
      </linearGradient>
      <linearGradient id={`${id}-gold`} x1="0" x2="0" y1="0" y2="1">
        <stop offset="0" stopColor="#f6e4a6" />
        <stop offset="0.55" stopColor="#e2c26a" />
        <stop offset="1" stopColor="#c9a24a" />
      </linearGradient>
      <linearGradient id={`${id}-edge`} x1="0" x2="0" y1="0" y2="1">
        <stop offset="0" stopColor="#fff" stopOpacity="0.3" />
        <stop offset="0.5" stopColor="#fff" stopOpacity="0.08" />
        <stop offset="1" stopColor="#fff" stopOpacity="0.16" />
      </linearGradient>
      <linearGradient id={`${id}-chip`} x1="0%" x2="100%" y1="0%">
        <stop offset={0} stopColor="#f7dd88" />
        <stop offset={0.3} stopColor="#e4bf5b" />
        <stop offset={0.65} stopColor="#c89b2f" />
        <stop offset={1} stopColor="#e9c669" />
      </linearGradient>
      <g clipPath={`url(#${id}-face)`}>
        <rect fill="#121214" height={CARD_FACE.height} width={CARD_FACE.width} />
        <rect fill="#1b1b1e" height={CARD_FACE.height} width={SEAM} />
        <g clipPath={`url(#${id}-lit)`}>
          <WatermarkArch index={0} radius={50} x={246} y={106} />
          <WatermarkArch index={0} radius={101} x={40} y={425} />
          <WatermarkArch index={0} radius={50} x={250} y={655} />
        </g>
        <rect fill={ref('sheen')} height={CARD_FACE.height} width={CARD_FACE.width} />
      </g>
      <rect
        fill="none"
        height={CARD_FACE.height - 1.2}
        rx="27.6"
        stroke="#fff"
        strokeOpacity="0.18"
        strokeWidth="1.2"
        width={CARD_FACE.width - 1.2}
        x="0.6"
        y="0.6"
      />
      <rect fill={ref('edge')} height={CARD_FACE.height - 60} rx="0.8" width="1.6" x="1.2" y="30" />
      <g transform={`translate(${LOCKUP_X.toFixed(1)} ${MARK_Y})`}>
        <g fill={ref('gold')} transform={`scale(${(MARK_WIDTH / MARK.width).toFixed(5)} ${((MARK_WIDTH / MARK.width) * MARK_STRETCH).toFixed(5)})`}>
          {MARK.paths.map((d) => (
            <path d={d} key={d.slice(0, 24)} />
          ))}
        </g>
        <g fill={ref('gold')} transform={`translate(${MARK_WIDTH + LOCKUP_GAP} ${(LETTERS_Y - MARK_Y).toFixed(1)}) scale(${LETTERS_SCALE.toFixed(5)})`}>
          {LETTERS.paths.map((d) => (
            <path d={d} key={d.slice(0, 24)} />
          ))}
        </g>
      </g>
      {bluetooth ? (
        <g transform={BLUETOOTH_TRANSFORM}>
          <path d={BLUETOOTH_MARK} fill={ref('gold')} fillRule="evenodd" />
        </g>
      ) : null}
      <path d={GROOVE} fill="none" stroke="#fff" strokeOpacity="0.17" strokeLinecap="round" strokeWidth="13" />
      <path d={GROOVE} fill="none" stroke="#050506" strokeLinecap="round" strokeWidth="10" />
      <rect fill="none" height="173.7" rx="10" stroke="#dcd9d2" strokeDasharray="7 4.5" strokeWidth="1.6" width="204.7" x="118.6" y="277.9" />
      <path d={NANO} fill="none" stroke="#dcd9d2" strokeDasharray="7 4.5" strokeLinejoin="round" strokeWidth="1.6" />
      <g transform={CHIP_TRANSFORM}>
        <rect fill={ref('chip')} height={CHIP_DESIGN.height} rx="7" stroke="#7c5e15" strokeWidth="1" width={CHIP_DESIGN.width} x="0" y="0" />
        <ChipContacts />
      </g>
      <path d={TAGLINE.path} fill="#ead287" />
      <path d={SITE_LINE.path} fill="#e2c26a" />
    </>
  );
}

export const CardOnPodium = React.memo(function CardOnPodium({
  kind,
  tone,
  label,
  className,
}: {
  kind: CardKind;
  /** Which podium; the Bluetooth card's is black by default, the plug-in card's white. */
  tone?: PodiumTone;
  /** What the picture shows, for visitors who do not see it; without it the picture is decoration. */
  label?: string;
  className?: string;
}) {
  const id = `bokmoo-card-${React.useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const podium = PODIUMS[tone ?? (kind === 'bluetooth' ? 'black' : 'white')];
  const white = podium === PODIUMS.white;
  const ref = (name: string) => `url(#${id}-${name})`;
  const side = white ? ['#ffffff', '#efede8', '#c6c1b8'] : ['#34343a', '#1b1b1e', '#0c0c0e'];
  const top = white ? ['#f8f6f2', '#e3e0d9'] : ['#26262a', '#121214'];
  return (
    <svg
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className={className}
      data-kind={kind}
      data-purpose="card-art"
      data-tone={white ? 'white' : 'black'}
      role={label ? 'img' : undefined}
      viewBox={`0 0 ${W} ${VIEW_HEIGHT}`}
    >
      <defs>
        <linearGradient id={`${id}-side`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor={side[0]} />
          <stop offset="0.45" stopColor={side[1]} />
          <stop offset="1" stopColor={side[2]} />
        </linearGradient>
        <linearGradient id={`${id}-top`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor={top[0]} />
          <stop offset="1" stopColor={top[1]} />
        </linearGradient>
        <linearGradient id={`${id}-band`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#f7e6ad" />
          <stop offset="0.45" stopColor="#d9ad55" />
          <stop offset="1" stopColor="#8f6a24" />
        </linearGradient>
        <linearGradient id={`${id}-shade`} x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity="0.35" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="0" />
          <stop offset="1" stopColor="#000" stopOpacity="0.5" />
        </linearGradient>
        <radialGradient id={`${id}-floor`}>
          <stop offset="0" stopColor="#fff" stopOpacity="0.09" />
          <stop offset="0.6" stopColor="#fff" stopOpacity="0.035" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </radialGradient>
        <filter height="260%" id={`${id}-wide`} width="140%" x="-20%" y="-80%">
          <feGaussianBlur stdDeviation="9" />
        </filter>
        <filter height="260%" id={`${id}-tight`} width="140%" x="-20%" y="-80%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
        <filter height="180%" id={`${id}-card`} width="120%" x="-10%" y="-40%">
          <feGaussianBlur stdDeviation="3" />
        </filter>
        <clipPath id={`${id}-surface`}>
          <ellipse cx={W / 2} cy={CY} rx={RX} ry={RY} />
        </clipPath>
      </defs>
      <g data-drop={podium.drop} data-purpose="podium" transform={`translate(0 ${podium.drop})`}>
        <ellipse cx={W / 2} cy={CY + podium.height + RY + 4} fill={ref('floor')} rx={RX * 1.2} ry={RY * 1.7} />
        <ellipse
          cx={W / 2 + 36}
          cy={CY + podium.height + RY - 2}
          fill="#000"
          filter={ref('wide')}
          opacity="0.55"
          rx={RX}
          ry={RY * 0.8}
        />
        {podium.bands.map(([from, to, paint]) => (
          <g key={`${from}-${to}`}>
            <path d={bandPath(from, to)} fill={ref(paint === 'gold' ? 'band' : 'side')} />
            {paint === 'gold' ? <path d={bandPath(from, to)} fill={ref('shade')} /> : null}
          </g>
        ))}
        <path d={`M${W / 2 - RX} ${CY + podium.height}A${RX} ${RY} 0 0 0 ${W / 2 + RX} ${CY + podium.height}Z`} fill={ref('band')} />
        <path d={`M${W / 2 - RX} ${CY + podium.height}A${RX} ${RY} 0 0 0 ${W / 2 + RX} ${CY + podium.height}Z`} fill={ref('shade')} />
        <ellipse cx={W / 2} cy={CY} fill={ref('top')} rx={RX} ry={RY} />
        <g clipPath={`url(#${id}-surface)`}>
          <ellipse cx={W / 2 + 8} cy={CY + 12} fill="#000" filter={ref('wide')} opacity={white ? 0.3 : 0.42} rx="372" ry="26" />
          <ellipse cx={W / 2} cy={CY + 9} fill="#000" filter={ref('tight')} opacity={white ? 0.55 : 0.75} rx="296" ry="15" />
        </g>
        {white ? null : <ellipse cx={W / 2} cy={CY} fill="none" rx={RX} ry={RY} stroke={ref('band')} strokeWidth="4" />}
        <rect
          fill="#000"
          filter={ref('card')}
          height={CARD_FACE.height}
          opacity="0.6"
          rx="28"
          width={CARD_FACE.width}
          x={W / 2 - CARD_FACE.width / 2 + 5}
          y={TOP + 6}
        />
        <g transform={`translate(${W / 2 - CARD_FACE.width / 2} ${TOP})`}>
          <CardFace bluetooth={kind === 'bluetooth'} id={id} />
        </g>
      </g>
    </svg>
  );
});

/** Interactive pointer-tilt handler matching Stitch BOKMOO-Nav 3D hover physics. */
function useCardTilt(isHero: boolean) {
  const ref = React.useRef<HTMLDivElement | null>(null);
  const onPointerMove = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      const el = ref.current;
      if (!el) return;
      if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const u = (event.clientX - rect.left) / rect.width - 0.5;
      const v = (event.clientY - rect.top) / rect.height - 0.5;
      el.style.setProperty('--rx', `${(-v * 20).toFixed(2)}deg`);
      el.style.setProperty('--ry', `${(u * 28 + (isHero ? 14 : 0)).toFixed(2)}deg`);
      el.style.setProperty('--up', isHero ? '-10px' : '-4px');
      el.dataset.active = 'true';
    },
    [isHero],
  );
  const onPointerReset = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    delete el.dataset.active;
    el.style.removeProperty('--rx');
    el.style.removeProperty('--ry');
    el.style.removeProperty('--up');
  }, []);
  return { ref, onPointerMove, onPointerReset };
}

/**
 * Hero floating 3D Bluetooth eSIM card hovering above the misty mountain lake
 * with brushed gold bevel rim, soft sheen, interactive pointer tilt, lake water reflection,
 * and expanding golden water ripples when touched or hovered.
 */
export const HeroFloatingCard = React.memo(function HeroFloatingCard({
  label,
  className,
}: {
  label: string;
  className?: string;
}) {
  const id = `bokmoo-hero3d-${React.useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const { ref, onPointerMove: tiltMove, onPointerReset } = useCardTilt(true);
  const paint = (name: string) => `url(#${id}-${name})`;

  const [ripples, setRipples] = React.useState<Array<{ id: number; kind: 'burst' | 'trail'; offsetX: number }>>([]);
  const seqRef = React.useRef(0);
  const lastTrailRef = React.useRef(0);
  const timersRef = React.useRef<Map<number, number>>(new Map());

  const removeRipple = React.useCallback((rippleId: number) => {
    const timer = timersRef.current.get(rippleId);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timersRef.current.delete(rippleId);
    }
    setRipples((prev) => prev.filter((item) => item.id !== rippleId));
  }, []);

  const emitRipple = React.useCallback(
    (kind: 'burst' | 'trail', offsetX = 0) => {
      if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
        return;
      }
      const nextId = ++seqRef.current;
      setRipples((prev) => [...prev.slice(-4), { id: nextId, kind, offsetX }]);
      if (typeof window !== 'undefined') {
        const ttl = kind === 'burst' ? 2400 : 1900;
        const timer = window.setTimeout(() => removeRipple(nextId), ttl);
        timersRef.current.set(nextId, timer);
      }
    },
    [removeRipple],
  );

  React.useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) {
        window.clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  const handleEnter = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      tiltMove(event);
      lastTrailRef.current = Date.now();
      emitRipple('burst', 0);
    },
    [emitRipple, tiltMove],
  );

  const handleMove = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      tiltMove(event);
      const now = Date.now();
      if (now - lastTrailRef.current < 380) return;
      lastTrailRef.current = now;
      const rect = ref.current?.getBoundingClientRect();
      const offsetX = rect && rect.width ? Math.round(((event.clientX - rect.left) / rect.width - 0.5) * 48) : 0;
      emitRipple('trail', offsetX);
    },
    [emitRipple, ref, tiltMove],
  );

  const handleDown = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      tiltMove(event);
      lastTrailRef.current = Date.now();
      emitRipple('burst', 0);
    },
    [emitRipple, tiltMove],
  );

  return (
    <div
      className={`bokmoo-hero-hit${className ? ` ${className}` : ''}`}
      data-purpose="hero-card"
      onPointerCancel={onPointerReset}
      onPointerDown={handleDown}
      onPointerEnter={handleEnter}
      onPointerLeave={onPointerReset}
      onPointerMove={handleMove}
      onPointerUp={onPointerReset}
      ref={ref}
    >
      {/* Expanding golden water ripples across the misty mountain lake */}
      <div aria-hidden="true" className="bokmoo-hero-ripples">
        {ripples.map((wave) => (
          <div
            className="bokmoo-hero-ripple-wave"
            data-kind={wave.kind}
            data-purpose="hero-water-ripple"
            key={wave.id}
            style={{ '--ripple-x': `${wave.offsetX}px` } as React.CSSProperties}
          >
            <span className="bokmoo-hero-ripple-bloom" />
            <span className="bokmoo-hero-ripple-ring bokmoo-hero-ripple-ring-1" />
            <span className="bokmoo-hero-ripple-ring bokmoo-hero-ripple-ring-2" />
            {wave.kind === 'burst' ? (
              <span
                className="bokmoo-hero-ripple-ring bokmoo-hero-ripple-ring-3"
                onAnimationEnd={() => removeRipple(wave.id)}
              />
            ) : null}
          </div>
        ))}
      </div>
      {/* Subtle golden water reflection column extending down into the lake */}
      <div aria-hidden="true" className="bokmoo-hero-reflection" />
      <svg
        aria-label={label}
        className="bokmoo-hero-tilt"
        data-kind="bluetooth"
        data-purpose="card-art"
        data-tone="black"
        role="img"
        viewBox="0 0 584 820"
      >
        <defs>
          <linearGradient id={`${id}-rim`} x1="0" x2=".23" y1="0" y2="1">
            <stop offset="0" stopColor="#ffe3ac" />
            <stop offset="0.24" stopColor="#8d7850" />
            <stop offset="0.48" stopColor="#1c1c22" />
            <stop offset="0.74" stopColor="#201c16" />
            <stop offset="1" stopColor="#f9c982" />
          </linearGradient>
          <linearGradient id={`${id}-bevel`} x1="0" x2="1" y1="0" y2="1">
            <stop offset="0" stopColor="#f6dd9c" />
            <stop offset="0.4" stopColor="#b89248" />
            <stop offset="0.75" stopColor="#352a18" />
            <stop offset="1" stopColor="#f7cf86" />
          </linearGradient>
          <linearGradient id={`${id}-glaze`} x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="#fff3d5" stopOpacity="0.16" />
            <stop offset="0.33" stopColor="#ffffff" stopOpacity="0" />
            <stop offset="0.67" stopColor="#ffffff" stopOpacity="0" />
            <stop offset="1" stopColor="#fdb568" stopOpacity="0.09" />
          </linearGradient>
        </defs>
        {/* 3D brushed gold card thickness & rim */}
        <rect fill={paint('bevel')} height="812" rx="34" width="576" x="8" y="4" />
        <rect fill={paint('rim')} height="810" rx="32" width="570" x="4" y="5" />
        <g transform="translate(10 12)">
          <CardFace bluetooth id={id} />
          <rect fill={paint('glaze')} height={CARD_FACE.height} opacity="0.52" rx="28" width={CARD_FACE.width} />
        </g>
      </svg>
    </div>
  );
});

/**
 * Architectural 3D plinth showcase for the two hardware cards:
 * cold brushed silver block + blue-silver halo for the direct-write plug-in card,
 * warm brushed champagne-gold block + amber halo for the flagship Bluetooth Smart eSIM card.
 */
export const CardOnPlinth = React.memo(function CardOnPlinth({
  kind,
  label,
  className,
}: {
  kind: CardKind;
  label?: string;
  className?: string;
}) {
  const id = `bokmoo-plinth-${React.useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  const isSmart = kind === 'bluetooth';
  const { ref, onPointerMove: tiltMove, onPointerReset } = useCardTilt(false);
  const paint = (name: string) => `url(#${id}-${name})`;
  const [pulseKey, setPulseKey] = React.useState(0);

  const handleEnter = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      tiltMove(event);
      if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      setPulseKey((k) => k + 1);
    },
    [tiltMove],
  );

  return (
    <div className={`bokmoo-plinth-stand${className ? ` ${className}` : ''}`} data-kind={kind}>
      {pulseKey > 0 ? (
        <div aria-hidden="true" className="bokmoo-plinth-ripples" key={pulseKey}>
          <span className="bokmoo-plinth-ripple-ring bokmoo-plinth-ripple-ring-1" />
          <span className="bokmoo-plinth-ripple-ring bokmoo-plinth-ripple-ring-2" />
        </div>
      ) : null}
      <svg aria-hidden="true" className="bokmoo-plinth-svg" viewBox="0 0 560 614">
        <defs>
          {isSmart ? (
            <>
              <linearGradient id={`${id}-roof`} x1="0" x2="1" y1="0" y2=".18">
                <stop offset="0" stopColor="#fff5cd" />
                <stop offset="0.25" stopColor="#f6c477" />
                <stop offset="0.5" stopColor="#ae7b44" />
                <stop offset="0.75" stopColor="#624832" />
                <stop offset="1" stopColor="#35291f" />
              </linearGradient>
              <linearGradient id={`${id}-wall`} x1="0" x2=".97" y1="0" y2=".3">
                <stop offset="0" stopColor="#fff5cd" />
                <stop offset="0.2" stopColor="#f6c477" />
                <stop offset="0.4" stopColor="#ae7b44" />
                <stop offset="0.6" stopColor="#624832" />
                <stop offset="0.8" stopColor="#35291f" />
                <stop offset="1" stopColor="#272423" />
              </linearGradient>
              <radialGradient id={`${id}-halo`}>
                <stop offset="0" stopColor="#ffbd65" stopOpacity="0.6" />
                <stop offset="0.5" stopColor="#ffbd65" stopOpacity="0.26" />
                <stop offset="1" stopColor="#ffbd65" stopOpacity="0" />
              </radialGradient>
            </>
          ) : (
            <>
              <linearGradient id={`${id}-roof`} x1="0" x2="1" y1="0" y2=".18">
                <stop offset="0" stopColor="#fffefa" />
                <stop offset="0.25" stopColor="#d2ccc5" />
                <stop offset="0.5" stopColor="#979694" />
                <stop offset="0.75" stopColor="#545451" />
                <stop offset="1" stopColor="#343434" />
              </linearGradient>
              <linearGradient id={`${id}-wall`} x1="0" x2=".97" y1="0" y2=".3">
                <stop offset="0" stopColor="#fffefa" />
                <stop offset="0.2" stopColor="#d2ccc5" />
                <stop offset="0.4" stopColor="#979694" />
                <stop offset="0.6" stopColor="#545451" />
                <stop offset="0.8" stopColor="#343434" />
                <stop offset="1" stopColor="#272423" />
              </linearGradient>
              <radialGradient id={`${id}-halo`}>
                <stop offset="0" stopColor="#bfc6d6" stopOpacity="0.56" />
                <stop offset="0.5" stopColor="#bfc6d6" stopOpacity="0.24" />
                <stop offset="1" stopColor="#bfc6d6" stopOpacity="0" />
              </radialGradient>
            </>
          )}
          <linearGradient id={`${id}-darkness`} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#090a0d" stopOpacity="0" />
            <stop offset="0.55" stopColor="#090a0d" stopOpacity="0.68" />
            <stop offset="1" stopColor="#090a0d" stopOpacity="1" />
          </linearGradient>
          <filter id={`${id}-blur`}>
            <feGaussianBlur stdDeviation="7" />
          </filter>
        </defs>
        <rect fill={paint('halo')} height="595" opacity="0.72" width="620" x="-32" y="-42" />
        <path d="M17 455L84 411H546L480 457Z" fill={paint('roof')} />
        <path d="M17 455L480 457V618H17Z" fill={paint('wall')} />
        <path d="M480 457L546 411V555L480 618Z" fill="#292422" />
        <path d="M17 609V455L480 457L546 411" fill="none" opacity="0.72" stroke="#ffeed2" strokeWidth="2" />
        <ellipse cx="290" cy="436" fill="#000" filter={paint('blur')} rx="175" ry="11" />
        <rect fill={paint('darkness')} height="165" width="560" x="0" y="455" />
      </svg>
      <div
        className="bokmoo-plinth-hit"
        onPointerCancel={onPointerReset}
        onPointerDown={handleEnter}
        onPointerEnter={handleEnter}
        onPointerLeave={onPointerReset}
        onPointerMove={tiltMove}
        onPointerUp={onPointerReset}
        ref={ref}
      >
        <svg
          aria-hidden={label ? undefined : true}
          aria-label={label}
          className="bokmoo-plinth-tilt"
          data-kind={kind}
          data-purpose="card-art"
          data-tone={isSmart ? 'black' : 'white'}
          role={label ? 'img' : undefined}
          viewBox={`0 0 ${CARD_FACE.width} ${CARD_FACE.height}`}
        >
          <CardFace bluetooth={isSmart} id={id} />
        </svg>
      </div>
    </div>
  );
});
