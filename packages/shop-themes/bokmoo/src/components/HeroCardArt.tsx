import React from 'react';
import {
  LOCKUP_BOX,
  LOCKUP_MARK_PATHS,
  LOCKUP_MARK_TRANSFORM,
  LOCKUP_WORDMARK_PATHS,
  LOCKUP_WORDMARK_TRANSFORM,
  RUNE_PATH,
} from '../lib/hero-lockup';

/**
 * The hero's card as the design draws it — the "late version v1" screen: the printed face as an HTML box
 * (solid black, rounded, lit from above) carrying the brand's lockup, the Bluetooth rune, the SIM holder
 * with its chip and the two lines of print, standing on a three-tier black-and-gold podium. Everything that
 * is a box is CSS; SVG is used only for what is drawn: the tone-on-tone rings on the face, the lockup (the
 * design's own ten paths under the design's own transforms — lib/hero-lockup.ts), the rune (the design's
 * stroked icon) and the SIM holder with its chip.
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
          {/* The design's lockup, as it is marked up: the two groups under the design's transforms, inside one
              group that carries the fill; then the rune beside it, top-right of this row. */}
          <svg
            aria-label="BOKMOO"
            className="bokmoo-hero-card-logo"
            role="img"
            viewBox={`0 0 ${LOCKUP_BOX.width} ${LOCKUP_BOX.height}`}
          >
            <g fill="#e2c26a">
              <g transform={LOCKUP_MARK_TRANSFORM}>
                {LOCKUP_MARK_PATHS.map((d) => (
                  <path d={d} key={d.slice(0, 24)} />
                ))}
              </g>
              <g transform={LOCKUP_WORDMARK_TRANSFORM}>
                {LOCKUP_WORDMARK_PATHS.map((d) => (
                  <path d={d} key={d.slice(0, 24)} />
                ))}
              </g>
            </g>
          </svg>
          <div aria-hidden="true" className="bokmoo-hero-card-rune">
            <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" viewBox="0 0 24 24">
              <path d={RUNE_PATH} />
            </svg>
          </div>
        </div>
        <div className="bokmoo-hero-card-tray-row">
          {/* The SIM holder with its chip exactly as the design's screen ("late version v1") marks it up: five light
              strokes — the outline is open above and below its middle and runs out at the chamfered corner
              bottom-right — two dashed outlines (the full-size SIM, the nano-SIM) and the chip inside the nano one.
              Every path and number below is the design's own, read from its markup by the evidence script. */}
          <svg aria-hidden="true" className="bokmoo-hero-card-tray" fill="none" viewBox="0 0 270 162" xmlns="http://www.w3.org/2000/svg">
            <path d="M 28 8 H 118" key="holder-0" stroke="#f5f5f5" strokeLinecap="round" strokeWidth="4.5" />
            <path d="M 134 8 H 236 A 16 16 0 0 1 252 24 V 68" key="holder-1" stroke="#f5f5f5" strokeLinecap="round" strokeWidth="4.5" />
            <path d="M 252 84 V 110 L 224 146 H 134" key="holder-2" stroke="#f5f5f5" strokeLinecap="round" strokeWidth="4.5" />
            <path d="M 118 146 H 28 A 16 16 0 0 1 12 130 V 84" key="holder-3" stroke="#f5f5f5" strokeLinecap="round" strokeWidth="4.5" />
            <path d="M 12 68 V 24 A 16 16 0 0 1 28 8" key="holder-4" stroke="#f5f5f5" strokeLinecap="round" strokeWidth="4.5" />
            <path d="M 46 22 H 178 A 10 10 0 0 1 188 32 V 96 L 168 126 H 46 A 10 10 0 0 1 36 116 V 32 A 10 10 0 0 1 46 22 Z" key="holder-5" stroke="#b5b5b5" strokeDasharray="6 4" strokeLinecap="round" strokeWidth="1.4" />
            <path d="M 50 26 H 158 A 8 8 0 0 1 166 34 V 86 L 150 110 H 50 A 8 8 0 0 1 42 102 V 34 A 8 8 0 0 1 50 26 Z" key="holder-6" stroke="#b5b5b5" strokeDasharray="5 3.5" strokeLinecap="round" strokeWidth="1.4" />
            <g transform="translate(54, 34)">
              <rect fill={`url(#${id}-chip)`} height="44" rx="7" stroke="#7c5e15" strokeWidth="1" width="50" x="0" y="0" />
              <rect fill="none" height="42" opacity="0.6" rx="6" stroke="#ffe89c" strokeWidth="0.6" width="48" x="1" y="1" />
                <path d="M 0 15 H 18 M 0 29 H 18" key="holder-7" stroke="#694e0e" strokeWidth="1.1" />
                <path d="M 32 15 H 50 M 32 29 H 50" key="holder-8" stroke="#694e0e" strokeWidth="1.1" />
                <path d="M 18 15 C 18 8 32 8 32 15 V 29 C 32 36 18 36 18 29 Z" key="holder-9" fill="none" stroke="#694e0e" strokeWidth="1.1" />
                <path d="M 25 0 V 10 M 25 34 V 44" key="holder-10" stroke="#694e0e" strokeWidth="1.1" />
                <path d="M 21 19 L 29 25 M 29 19 L 21 25" key="holder-11" opacity="0.5" stroke="#694e0e" strokeWidth="0.8" />
              </g>
            <defs>
              <linearGradient id={`${id}-chip`} x1="0%" x2="100%" y1="0%">
                <stop offset={0} stopColor="#f7dd88" />
                <stop offset={0.3} stopColor="#e4bf5b" />
                <stop offset={0.65} stopColor="#c89b2f" />
                <stop offset={1} stopColor="#e9c669" />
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
