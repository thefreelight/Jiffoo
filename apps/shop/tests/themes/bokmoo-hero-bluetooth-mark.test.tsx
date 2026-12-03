import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { BLUETOOTH_MARK, CardOnPodium } from '@shop-themes/bokmoo/src/components/CardArt';
import { HeroCardArt } from '@shop-themes/bokmoo/src/components/HeroCardArt';
import { RUNE_PATH } from '@shop-themes/bokmoo/src/lib/hero-lockup';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const themeRoot = path.resolve(__dirname, '../../../../packages/shop-themes/bokmoo');
const componentsDir = path.join(themeRoot, 'src/components');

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

describe('bokmoo cards', () => {
  it('draw the hardware section\u2019s card with its Bluetooth mark filled in its own shape', () => {
    // The cards of the hardware section are drawn in code (CardArt) since 1.1.79: the product render as a
    // picture had put 60 KB in the runtime and blurred on high-density screens. Their Bluetooth mark — the one
    // that once shipped invisible (#604) — is a filled outline, line for line the one CardArt keeps (1.1.79:
    // the stroked version had a spike above and below, and first a line the mark does not have) — and its fill
    // is checked to be a colour that exists.
    const { container } = render(<CardOnPodium kind="bluetooth" label="card" />);
    const art = container.querySelector<SVGSVGElement>('svg[data-purpose="card-art"]');

    expect(art, 'the card is drawn').toBeTruthy();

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

  // Since 1.1.85 the two cards of the hardware section print the design's chip — the same construction the hero
  // card has (a 50 × 44 pad, a light inner rim, contacts that run in from the sides to a rounded pad, a lead
  // from the top and the bottom, a small cross) — in the box the cards always gave their chip, which is
  // longer than it is wide; and the Bluetooth mark is the size the design gives it beside the lockup, where
  // it used to stand at twice that. The numbers below are the design's own, and the box is the cards' own
  // before this change: they are written here, not read from the component, so that the page is measured
  // against something other than itself.
  const DESIGN_CHIP: {
    pad: Record<string, string>;
    rim: Record<string, string>;
    lines: Record<string, string>[];
    gradient: [string, string][];
  } = {
    pad: { x: '0', y: '0', width: '50', height: '44', rx: '7', stroke: '#7c5e15', 'stroke-width': '1' },
    rim: { x: '1', y: '1', width: '48', height: '42', rx: '6', stroke: '#ffe89c', 'stroke-width': '0.6', opacity: '0.6', fill: 'none' },
    lines: [
      { d: 'M 0 15 H 18 M 0 29 H 18', stroke: '#694e0e', 'stroke-width': '1.1' },
      { d: 'M 32 15 H 50 M 32 29 H 50', stroke: '#694e0e', 'stroke-width': '1.1' },
      { d: 'M 18 15 C 18 8 32 8 32 15 V 29 C 32 36 18 36 18 29 Z', stroke: '#694e0e', 'stroke-width': '1.1', fill: 'none' },
      { d: 'M 25 0 V 10 M 25 34 V 44', stroke: '#694e0e', 'stroke-width': '1.1' },
      { d: 'M 21 19 L 29 25 M 29 19 L 21 25', stroke: '#694e0e', 'stroke-width': '0.8', opacity: '0.5' },
    ],
    gradient: [
      ['0', '#f7dd88'],
      ['0.3', '#e4bf5b'],
      ['0.65', '#c89b2f'],
      ['1', '#e9c669'],
    ],
  };
  /** The chip's box on the card's face, as the cards drew it before the design's chip came: where and how large it must stay. */
  const CHIP_BOX = { x: 146, y: 302, width: 99.5, height: 94.5 };
  /** The design's sizes of the two marks beside each other on the home page's card: the rune's box, and the brand's mark's height. */
  const DESIGN_RUNE_OVER_MARK = 20 / 17;

  type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };
  /**
   * The transform of an SVG group, as the matrix a browser applies it as. It reads the two forms the card art
   * writes — `translate(x y)` and `scale(sx sy)` — and refuses any other, so that a transform written
   * differently is not silently read as something else. The steps compose as SVG applies them: right to left.
   */
  function matrixOf(transform: string | null): { a: number; b: number; c: number; d: number; e: number; f: number } {
    if (!transform) return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    const steps = [...transform.matchAll(/(translate|scale)\(\s*([^()]*)\)/g)];
    if (steps.map((step) => step[0]).join(' ').replace(/\s+/g, ' ').trim() !== transform.replace(/\s+/g, ' ').trim()) {
      throw new Error(`a transform this reader does not know: "${transform}"`);
    }
    const multiply = (m: Matrix, n: Matrix): Matrix => ({
      a: m.a * n.a + m.c * n.b, b: m.b * n.a + m.d * n.b, c: m.a * n.c + m.c * n.d, d: m.b * n.c + m.d * n.d,
      e: m.a * n.e + m.c * n.f + m.e, f: m.b * n.e + m.d * n.f + m.f,
    });
    let m: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    for (const step of steps) {
      const numbers = step[2].trim().split(/[\s,]+/).map(Number);
      if (step[1] === 'translate') {
        if (numbers.length !== 2 || numbers.some(Number.isNaN)) throw new Error(`translate with other than two numbers: "${step[0]}"`);
        m = multiply(m, { a: 1, b: 0, c: 0, d: 1, e: numbers[0], f: numbers[1] });
      } else {
        if (numbers.length < 1 || numbers.length > 2 || numbers.some(Number.isNaN)) throw new Error(`scale with other than one or two numbers: "${step[0]}"`);
        const [sx, sy = sx] = numbers;
        m = multiply(m, { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 });
      }
    }
    return m;
  }
  function expectAttrs(element: Element, expected: Record<string, string>, what: string) {
    for (const [name, value] of Object.entries(expected)) {
      expect(element.getAttribute(name), `${what}: ${name}`).toBe(value);
    }
  }

  function chipOf(container: HTMLElement, kind: 'plug-in' | 'bluetooth') {
    const art = container.querySelector(`svg[data-purpose="card-art"][data-kind="${kind}"]`)!;
    const pad = [...art.querySelectorAll('rect[fill^="url(#"]')].find((rect) => rect.getAttribute('rx') === DESIGN_CHIP.pad.rx);
    return { art, pad: pad ?? null, group: pad?.parentElement ?? null };
  }

  describe('print the design\u2019s chip in the box the cards give it', () => {
    it('on both cards, every part as the design marks it up', () => {
      for (const kind of ['plug-in', 'bluetooth'] as const) {
        const { container } = render(<CardOnPodium kind={kind} label="card" />);
        const { pad, group } = chipOf(container, kind);

        expect(pad, `${kind}: the chip is drawn`).toBeTruthy();
        expectAttrs(pad!, DESIGN_CHIP.pad, `${kind}: the chip's pad`);
        const rim = group!.querySelector('rect[stroke="#ffe89c"]');
        expect(rim, `${kind}: the pad's inner rim`).toBeTruthy();
        expectAttrs(rim!, DESIGN_CHIP.rim, `${kind}: the inner rim`);
        const paths = [...group!.querySelectorAll('path')];
        expect(paths, `${kind}: the chip's contacts, five paths`).toHaveLength(DESIGN_CHIP.lines.length);
        DESIGN_CHIP.lines.forEach((line, index) => expectAttrs(paths[index], line, `${kind}: contact ${index}`));
        // nothing else is in the chip's group: the pad, the rim, five paths
        expect(group!.children, `${kind}: the chip's group holds the pad and its contacts, nothing more`).toHaveLength(7);
      }
    });

    it('in the box the cards always gave it — the same place, the same size', () => {
      for (const kind of ['plug-in', 'bluetooth'] as const) {
        const { container } = render(<CardOnPodium kind={kind} label="card" />);
        const { group, pad } = chipOf(container, kind);

        const matrix = matrixOf(group!.getAttribute('transform'));
        // the design's 50 × 44 box, carried through the group's transform
        const corner = (x: number, y: number) => ({ x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f });
        const origin = corner(0, 0);
        const far = corner(Number(DESIGN_CHIP.pad.width), Number(DESIGN_CHIP.pad.height));
        expect(origin.x, `${kind}: the chip's left edge`).toBeCloseTo(CHIP_BOX.x, 5);
        expect(origin.y, `${kind}: the chip's top edge`).toBeCloseTo(CHIP_BOX.y, 5);
        expect(far.x - origin.x, `${kind}: the chip's width`).toBeCloseTo(CHIP_BOX.width, 5);
        expect(far.y - origin.y, `${kind}: the chip's height`).toBeCloseTo(CHIP_BOX.height, 5);
        // drawn upright: the two axes stay apart, and neither flips
        expect(matrix.b, `${kind}: the chip is not skewed`).toBeCloseTo(0, 6);
        expect(matrix.c, `${kind}: the chip is not skewed`).toBeCloseTo(0, 6);
        expect(matrix.a, `${kind}: the chip is not mirrored`).toBeGreaterThan(0);
        expect(matrix.d, `${kind}: the chip is not mirrored`).toBeGreaterThan(0);
        // the group is the pad's own parent: no second transform between them to move the chip
        expect(pad!.parentElement, `${kind}: the chip's pad sits directly in the group that places it`).toBe(group);
      }
    });

    it('in the design\u2019s gold, four stops across', () => {
      for (const kind of ['plug-in', 'bluetooth'] as const) {
        const { container } = render(<CardOnPodium kind={kind} label="card" />);
        const { pad } = chipOf(container, kind);

        const fill = pad!.getAttribute('fill') ?? '';
        expect(fill.startsWith('url(#'), `${kind}: the pad is filled with a gradient`).toBe(true);
        const gradient = document.getElementById(fill.slice(5, -1));
        expect(gradient, `${kind}: the gradient exists`).toBeTruthy();
        expect(gradient!.getAttribute('x1'), `${kind}: the gold runs across`).toBe('0%');
        expect(gradient!.getAttribute('x2'), `${kind}: the gold runs across`).toBe('100%');
        const stops = [...gradient!.querySelectorAll('stop')].map((stop) => [stop.getAttribute('offset'), stop.getAttribute('stop-color')]);
        expect(stops, `${kind}: the design's four stops`).toEqual(DESIGN_CHIP.gradient);
      }
    });
  });

  describe('draw the Bluetooth mark at the size the design gives it', () => {
    it('as tall against the lockup\u2019s mark as on the home page\u2019s card, and where it stood', () => {
      const { container } = render(<CardOnPodium kind="bluetooth" label="card" />);
      const art = container.querySelector<SVGSVGElement>('svg[data-purpose="card-art"][data-kind="bluetooth"]')!;
      const mark = [...art.querySelectorAll('path')].find((path) => path.getAttribute('d')?.startsWith('M489.7 84'))!;

      // the mark's box as its path draws it: x 469.6–521.7, y 84–166
      const BOX = { x: 469.6, y: 84, width: 52.1, height: 82 };
      const matrix = matrixOf(mark.parentElement!.getAttribute('transform'));
      const corner = (x: number, y: number) => ({ x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f });
      const origin = corner(BOX.x, BOX.y);
      const far = corner(BOX.x + BOX.width, BOX.y + BOX.height);
      // scaled about its centre: the centre stays where the path puts it
      const centre = { x: (origin.x + far.x) / 2, y: (origin.y + far.y) / 2 };
      expect(centre.x, 'the mark stays centred where it was').toBeCloseTo(BOX.x + BOX.width / 2, 5);
      expect(centre.y, 'the mark stays centred where it was').toBeCloseTo(BOX.y + BOX.height / 2, 5);
      // the mark's height against the lockup's: the design's proportion, read from its page (a 20px rune beside a 17px mark)
      const markHeight = (far.y - origin.y);
      const lockupMarkHeight = 967.6 * (113 / 3043.2) * 1.1;
      expect(markHeight / lockupMarkHeight, 'the mark\u2019s height against the lockup\u2019s').toBeCloseTo(DESIGN_RUNE_OVER_MARK, 2);
      // and smaller than it was, not larger
      expect(matrix.a, 'the mark is scaled down').toBeLessThan(1);
      expect(matrix.a, 'the mark keeps its proportions').toBeCloseTo(matrix.d, 6);
    });

    it('not at all on the plug-in card', () => {
      const { container } = render(<CardOnPodium kind="plug-in" label="card" />);
      const art = container.querySelector<SVGSVGElement>('svg[data-purpose="card-art"][data-kind="plug-in"]')!;
      expect([...art.querySelectorAll('path')].filter((path) => path.getAttribute('d')?.startsWith('M489.7 84'))).toHaveLength(0);
    });
  });

  it('draw the hero\u2019s card with the rune the design marks up: stroked, in a colour that exists, with words for what it shows', () => {
    // Since 1.1.82 the hero's card is the design's own construction (HeroCardArt: the face an HTML box, the
    // podium CSS shapes, the lockup, the rune and the SIM holder SVG). The rune is the design's stroked icon in
    // the corner of the lockup row. An outline icon is `fill="none"` plus a stroke: without a stroke colour it
    // is in the DOM, at the right place and size, and paints nothing — so the colour is followed from the
    // path to the rule that gives it one, and the joins are round, as the design's: a sharp join is what put a
    // spike above and below the stroked mark of 1.1.78.
    const { container } = render(<HeroCardArt label="card" />);
    const art = container.querySelector<HTMLElement>('[data-purpose="card-art"]');

    expect(art?.getAttribute('role')).toBe('img');
    expect(art?.getAttribute('aria-label')).toBe('card');

    const rune = art!.querySelector('svg.bokmoo-hero-card-rune, .bokmoo-hero-card-rune svg')!;
    const stroke = rune.querySelector('path')!;
    expect(stroke.getAttribute('d')).toBe(RUNE_PATH);
    expect(rune.getAttribute('stroke'), 'the stroke colour is not the icon\u2019s own: it is inherited').toBe('currentColor');
    expect(rune.getAttribute('fill')).toBe('none');
    expect(stroke.getAttribute('fill'), 'the path takes the icon\u2019s fill: none').toBeNull();
    expect(stroke.getAttribute('stroke'), 'the path takes the icon\u2019s stroke: currentColor').toBeNull();
    expect(rune.getAttribute('stroke-linecap')).toBe('round');
    expect(rune.getAttribute('stroke-linejoin')).toBe('round');
    expect(Number(rune.getAttribute('stroke-width'))).toBeGreaterThan(0);
    // currentColor resolves through the rune's box, which the stylesheet gives a colour of its own
    const colourRule = readFileSync(path.join(themeRoot, 'src/tokens.css'), 'utf8')
      .match(new RegExp(`\\.bokmoo-hero-card-rune\\s*\\{[^}]*\\}`))?.[0];
    expect(colourRule, 'the rune\u2019s box has a rule of its own').toBeTruthy();
    expect(colourRule, 'the rune\u2019s box carries the colour its stroke takes').toMatch(/\bcolor:\s*#[0-9a-f]{3,8}\b/i);
    // and it is not the hardware card's filled mark wearing a stroke
    expect(RUNE_PATH).not.toBe(BLUETOOTH_MARK);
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
