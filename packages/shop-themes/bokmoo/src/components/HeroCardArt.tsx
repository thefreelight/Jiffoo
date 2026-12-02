import React from 'react';
import { LETTERS, MARK } from '../lib/card-art';
import { BLUETOOTH_MARK } from './CardArt';

/**
 * The hero's card as the design draws it — the "late version v1" screen: the printed face as an HTML box
 * (solid black, rounded, lit from above) carrying the brand's lockup, the Bluetooth rune, the SIM holder
 * with its chip and the two lines of print, standing on a three-tier black-and-gold podium. Everything that
 * is a box is CSS; SVG is used only for what is drawn: the tone-on-tone rings on the face, the lockup (the
 * brand's own paths from lib/card-art.ts), the rune (the filled outline CardArt keeps — a stroked one
 * grows spikes above and below) and the SIM holder with its chip.
 *
 * The whole card is sized in container-query units (the card's own width is 100cqw), so it scales as one
 * piece from a phone to the hero's full width: see the "Home stage" block of the stylesheet.
 */
export const HeroCardArt = React.memo(function HeroCardArt({ label }: { label?: string }) {
  const id = `bokmoo-hero-card-${React.useId().replace(/[^a-zA-Z0-9]/g, '')}`;
  return (
    <div
      aria-hidden={label ? undefined : true}
      aria-label={label}
      className="bokmoo-hero-card"
      data-kind="bluetooth"
      data-purpose="card-art"
      data-tone="black"
      role={label ? 'img' : undefined}
    >
      <div className="bokmoo-hero-card-face">
        <svg aria-hidden="true" className="bokmoo-hero-card-rings" fill="none" viewBox="0 0 340 390" xmlns="http://www.w3.org/2000/svg">
          <circle cx="100" cy="200" r="160" stroke="#262420" strokeWidth="46" />
          <circle cx="240" cy="280" r="130" stroke="#201e1a" strokeWidth="40" />
          <path d="M-20 180 C40 60, 160 30, 240 160" stroke="#22201b" strokeLinecap="round" strokeWidth="36" />
        </svg>
        <div aria-hidden="true" className="bokmoo-hero-card-logo-row">
          {/* The lockup as the card prints it: the mark scaled into the 750 × 82 box, the wordmark beside it. */}
          <svg className="bokmoo-hero-card-logo" fill="#e2c26a" viewBox="0 0 750 82">
            <g transform="translate(0 0) scale(.08) translate(-49.42 -140.06)">
              {MARK.paths.map((d) => (
                <path d={d} key={d.slice(0, 24)} />
              ))}
            </g>
            <g transform="translate(270 15) scale(.9) translate(-42.62 -30)">
              {LETTERS.paths.map((d) => (
                <path d={d} key={d.slice(0, 24)} />
              ))}
            </g>
          </svg>
        </div>
        <div aria-hidden="true" className="bokmoo-hero-card-rune">
          {/* The mark's own box on the printed card (x 469.6–521.7, y 84–166), as CardArt draws it. */}
          <svg viewBox="469.6 84 52.1 82">
            <path d={BLUETOOTH_MARK} fill="#e5c365" fillRule="evenodd" />
          </svg>
        </div>
        <div className="bokmoo-hero-card-tray-row">
          <svg aria-hidden="true" className="bokmoo-hero-card-tray" fill="none" viewBox="0 0 270 162" xmlns="http://www.w3.org/2000/svg">
            {/* The holder as the design draws it: one light line around the full-size SIM outline (rounded corners,
                a chamfered corner bottom-right, one notch in the middle of the left side to lift the card out),
                and two dashed outlines inside — the full-size SIM and the nano-SIM. */}
            <path d="M 28 8 H 236 A 16 16 0 0 1 252 24 V 110 L 224 146 H 28 A 16 16 0 0 1 12 130 V 98" stroke="#f5f5f5" strokeLinecap="round" strokeWidth="4.5" />
            <path d="M 12 64 V 24 A 16 16 0 0 1 28 8" stroke="#f5f5f5" strokeLinecap="round" strokeWidth="4.5" />
            <path d="M 46 22 H 178 A 10 10 0 0 1 188 32 V 96 L 168 126 H 46 A 10 10 0 0 1 36 116 V 32 A 10 10 0 0 1 46 22 Z" stroke="#b5b5b5" strokeDasharray="6 4" strokeLinecap="round" strokeWidth="1.4" />
            <path d="M 50 26 H 158 A 8 8 0 0 1 166 34 V 86 L 150 110 H 50 A 8 8 0 0 1 42 102 V 34 A 8 8 0 0 1 50 26 Z" stroke="#b5b5b5" strokeDasharray="5 3.5" strokeLinecap="round" strokeWidth="1.4" />
            {/* The chip as the design shows it: the CardArt layout (a rounded square, an octagonal pad in the
                middle fed from every edge), at the size and place measured on the design image against the
                nano-SIM outline (see the evidence scripts). */}
            <g>
              <rect fill={`url(#${id}-chip)`} height={44.6} rx={10.7} stroke="#7a5a16" strokeWidth="1.2" width={50.8} x={49.5} y={21} />
              <g fill="none" stroke="#6e5212" strokeOpacity="0.8" strokeLinejoin="round" strokeWidth="1.1">
                <path d="M67.8 34.4H82.0L85.1 37.0V49.5L82.0 52.2H67.8L64.7 49.5V37.0Z" />
                <path d="M74.9 21.0L74.9 28.1" />
                <path d="M74.9 28.1L67.8 34.4" />
                <path d="M74.9 28.1L82.0 34.4" />
                <path d="M74.9 65.6L74.9 58.4" />
                <path d="M74.9 58.4L67.8 52.2" />
                <path d="M74.9 58.4L82.0 52.2" />
                <path d="M49.5 37.0L67.8 37.0" />
                <path d="M49.5 49.5L67.8 49.5" />
                <path d="M56.6 37.0L56.6 49.5" />
                <path d="M100.3 37.0L82.0 37.0" />
                <path d="M100.3 49.5L82.0 49.5" />
                <path d="M93.2 37.0L93.2 49.5" />
              </g>
            </g>
            <defs>
              <linearGradient id={`${id}-chip`} x1="0" x2="1" y1="0" y2="1">
                <stop offset="0" stopColor="#f6df8d" />
                <stop offset="0.55" stopColor="#dcb44e" />
                <stop offset="1" stopColor="#c3922c" />
              </linearGradient>
            </defs>
          </svg>
        </div>
        <div className="bokmoo-hero-card-lines">
          <p className="bokmoo-hero-card-line1">YOUR GLOBAL PARTNER.</p>
          <p className="bokmoo-hero-card-line2">BOKMOO.COM</p>
        </div>
      </div>
      <div aria-hidden="true" className="bokmoo-hero-card-podium">
        <div className="bokmoo-hero-card-podium-shadow" />
        <div className="bokmoo-hero-card-podium-top">
          <div className="bokmoo-hero-card-podium-top-rim">
            <div className="bokmoo-hero-card-podium-top-face">
              <div className="bokmoo-hero-card-podium-top-glint" />
              <div className="bokmoo-hero-card-podium-top-inner" />
              <div className="bokmoo-hero-card-podium-top-cardshadow" />
            </div>
          </div>
        </div>
        <div className="bokmoo-hero-card-podium-side">
          <div className="bokmoo-hero-card-podium-side-l" />
          <div className="bokmoo-hero-card-podium-side-r" />
        </div>
        <div className="bokmoo-hero-card-podium-base">
          <div className="bokmoo-hero-card-podium-base-face">
            <div className="bokmoo-hero-card-podium-base-inner" />
          </div>
        </div>
        <div className="bokmoo-hero-card-podium-floor" />
      </div>
    </div>
  );
});
