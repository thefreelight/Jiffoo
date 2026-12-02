import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HomePage } from '@shop-themes/bokmoo/src/components/HomePage';
import { BLUETOOTH_MARK } from '@shop-themes/bokmoo/src/components/CardArt';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const componentsDir = path.resolve(__dirname, '../../../../packages/shop-themes/bokmoo/src/components');

const SVG_TAG = /<svg\b([^>]*?)>([\s\S]*?)<\/svg>/g;
const CLASS_ATTR = /className="([^"]*)"/;

/**
 * An outline icon is `fill="none"` plus a stroke. Without a stroke colour it
 * is still in the DOM, at the right place and size, but paints nothing. That
 * is how the hero card's Bluetooth mark shipped invisible: it was ported from
 * the design without the class that gives the stroke its colour.
 */
function hasStrokeColour(attrs: string, body: string): boolean {
  if (/\bstroke="[^"]+"/.test(attrs) || /\bstroke="[^"]+"/.test(body)) return true;
  const classes = CLASS_ATTR.exec(attrs)?.[1] ?? '';
  return /\bstroke-current\b/.test(classes);
}

function outlineIconsWithoutStroke(source: string): string[] {
  const offenders: string[] = [];
  for (const match of source.matchAll(SVG_TAG)) {
    const attrs = match[1] ?? '';
    const body = match[2] ?? '';
    // A fill class outranks the fill="none" attribute, so the icon is painted.
    const filledByClass = /\bfill-(?!none\b)[a-z]/.test(CLASS_ATTR.exec(attrs)?.[1] ?? '');
    if (/\bfill="none"/.test(attrs) && !filledByClass && !hasStrokeColour(attrs, body)) {
      const line = source.slice(0, match.index).split('\n').length;
      offenders.push(`line ${line}: ${attrs.trim().slice(0, 90)}`);
    }
  }
  return offenders;
}

describe('bokmoo hero card', () => {
  it('is the drawn Bluetooth card, its mark filled in its own shape, with words for what it shows', () => {
    // Since 1.1.77 the hero's card is drawn in code: the product render as a picture had put 60 KB in the
    // runtime and blurred on high-density screens. Since 1.1.82 it is the design's own construction
    // (HeroCardArt: the face an HTML box, the podium CSS shapes, the lockup, the rune and the SIM holder
    // SVG). The mark that once shipped invisible (#604) is a filled outline now, line for line the one
    // CardArt keeps (1.1.79: the stroked version had a spike above and below, and first a line the mark does
    // not have) — its fill is checked to be a colour that exists — and a reader gets words.
    const { container } = render(<HomePage locale="en" />);
    const art = container.querySelector<HTMLElement>('[data-purpose="hero-card"] [data-purpose="card-art"]');

    expect(art, 'the hero carries the drawn card').toBeTruthy();
    expect(art?.getAttribute('role')).toBe('img');
    expect(art?.getAttribute('aria-label')).toMatch(/Bluetooth eSIM card/);
    expect(container.querySelector('[data-purpose="hero-card"] img'), 'no picture is left in the hero').toBeNull();

    const mark = [...art!.querySelectorAll('path')].find((path) => path.getAttribute('d')?.startsWith('M489.7 84'));
    expect(mark?.getAttribute('d'), 'the mark, line for line').toBe(BLUETOOTH_MARK);
    expect(mark, 'the Bluetooth mark, as the outline of its three strokes').toBeTruthy();
    // filled with a colour of its own, or with a gradient that exists — either way it is painted, not left to inherit
    const fill = mark!.getAttribute('fill') ?? '';
    const painted = /^#[0-9a-f]{3,8}$/i.test(fill) || (fill.startsWith('url(#') && Boolean(document.getElementById(fill.slice(5, -1))));
    expect(painted, `the mark is filled, not left to inherit (fill="${fill}")`).toBe(true);
    expect(mark!.getAttribute('fill-rule')).toBe('evenodd');
    // once around the outside, and the two triangles of the bows left open: three subpaths, not a line more
    expect(BLUETOOTH_MARK.match(/M/g)).toHaveLength(3);
    expect(BLUETOOTH_MARK).not.toMatch(/[^MLZ0-9. -]/);
    // the mark's box on the card: 46 wide, 82 tall, its stem 8.6 across — as the reference prints it
    expect(BLUETOOTH_MARK).toMatch(/^M489\.7 84\.0L489\.7 115\.2/);
    // the right notch between the bows, then up to the upper point; the left ends cut square at x 469.6
    expect(BLUETOOTH_MARK).toContain('L500.4 125.0L521.7 105.4L500.1 84.0Z');
    expect(BLUETOOTH_MARK.match(/L469\.6 (108\.5|141\.5)/g)).toHaveLength(2);
  });

  it('gives every outline icon in the theme a stroke colour', () => {
    const offenders = readdirSync(componentsDir)
      .filter((file) => file.endsWith('.tsx'))
      .flatMap((file) =>
        outlineIconsWithoutStroke(readFileSync(path.join(componentsDir, file), 'utf8')).map(
          (icon) => `${file}:${icon}`,
        ),
      );

    expect(offenders, 'outline SVGs without a stroke colour render invisible').toEqual([]);
  });
});
