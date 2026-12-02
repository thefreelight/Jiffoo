import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HomePage } from '@shop-themes/bokmoo/src/components/HomePage';
import { APP_READER_IMAGE } from '@shop-themes/bokmoo/src/lib/embedded-images';
import { CardOnPodium } from '@shop-themes/bokmoo/src/components/CardArt';
import { HeroCardArt } from '@shop-themes/bokmoo/src/components/HeroCardArt';
import { LETTERS, MARK } from '@shop-themes/bokmoo/src/lib/card-art';

// The home page's stage (2026-11-29, bokmoo 1.1.76; the card drawn in code 2026-11-30, bokmoo 1.1.77; the
// card rebuilt as HTML and CSS from the design 2026-12-02, bokmoo 1.1.82). The hero's card used to be drawn in
// CSS, 340 × 390 — squat next to the real 42 × 54 mm card — on a pedestal put together from two outlined
// ellipses and a rectangle, and it did not line up. Then it was the product render as a picture, cut out and
// carried inside the runtime; then outlines from the brand's own files (CardArt). It is now the design's own
// construction (HeroCardArt): the printed face as an HTML box carrying the lockup, the Bluetooth rune, the SIM
// holder with its chip and the two lines of print, standing on a podium built from CSS shapes — sharp at any
// size, and a few kilobytes where the picture was over a hundred. The phone used to show a panel and three
// list rows; it now shows the app's card page as the app draws it, the sheet that downloads an eSIM onto the
// card included.

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const themeRoot = path.resolve(__dirname, '../../../../packages/shop-themes/bokmoo');
const read = (file: string) => readFileSync(path.join(themeRoot, file), 'utf8');

const START = '/* >>> Home stage';
const END = '/* <<< Home stage end */\n';
const block = (file: string) => {
  const source = read(file);
  const at = source.indexOf(START);
  const until = source.indexOf(END, at);
  return source.slice(at, until + END.length);
};

const bytesOf = (dataUri: string) => Buffer.from(dataUri.slice(dataUri.indexOf(',') + 1), 'base64');
const phone = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-purpose="app-phone-mockup"]')!;
const hero = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-purpose="hero-card"] [data-purpose="card-art"]');
const textOf = (element: Element, selector: string) => element.querySelector(selector)?.textContent ?? '';

describe('the stage’s stylesheet', () => {
  it('is the same block in both stylesheets', () => {
    expect(block('src/tokens.css')).toBe(block('theme-pack/tokens.css'));
  });

  it('styles every class the stage and the phone use', () => {
    const css = block('src/tokens.css');
    const classes = new Set<string>();
    for (const file of ['src/components/HomeStage.tsx', 'src/components/PhoneCardPage.tsx']) {
      for (const match of read(file).matchAll(/\bbokmoo-(?:stage|phone)[a-z-]*\b/g)) classes.add(match[0]);
    }
    expect(classes.size).toBeGreaterThan(30);
    for (const className of classes) expect(css, className).toContain(`.${className}`);
    // no top-level rule is declared twice (a rule inside a media query is a breakpoint of its own)
    const selectors = [...css.matchAll(/^(\.[^{]*?) \{\s*$/gm)].map((match) => match[1]);
    expect(selectors.length).toBeGreaterThan(30);
    expect(new Set(selectors).size, 'no rule is declared twice').toBe(selectors.length);
    // the card is one piece scaled in container-query units (its own width is the query's), so none of its
    // sizes may be in pixels: a px would stay put while the rest of the card scales. Lines and shadows stay
    // in px on purpose (a hairline does not get thicker on a wider screen), so only the sizes are checked.
    for (const rule of css.matchAll(/^(\.bokmoo-hero-card[^{]*) \{([^}]*)\}/gm)) {
      const sizes = [...rule[2].matchAll(/^\s*(?:width|height|min-width|min-height|max-width|max-height|padding(?:-\w+)?|margin(?:-\w+)?|(?:top|right|bottom|left)|gap|border-radius)\s*:\s*([^;]+);/gm)];
      const px = sizes.filter(([, , value]) => /(^|[^a-z0-9.])-?\d*\.?\d+px\b/.test(value!)).map((m) => m[0].trim());
      expect(px, `${rule[1].trim()} sizes in px`).toEqual([]);
    }
    // the SIM holder is drawn at the design's width, and its rule is not overridden by a second one
    expect(css.match(/^\.bokmoo-hero-card-tray \{/gm)).toHaveLength(1);
    expect(css).toMatch(/^\.bokmoo-hero-card-tray \{[^}]*width: 54cqw;/m);
    // the face and its logo row are boxes of the design's kind (border-box: the width is the outer one, padding
    // inside). As content-box the padding and the row's own padding would widen them past the design's measures,
    // and every part of the card would sit off its place: tray 69% of the card instead of 79%.
    for (const selector of ['.bokmoo-hero-card-face', '.bokmoo-hero-card-logo-row']) {
      expect(css).toMatch(new RegExp(`^${selector.replace(/\./g, '\\.')} \\{[^}]*\\n  box-sizing: border-box;`, 'm'));
    }
    // the card keeps the design's proportions: 340 wide, 390 high, the face 68cqw of the stage
    expect(css).toMatch(/^\.bokmoo-hero-card-face \{[^}]*\n {2}width: 68cqw;[^}]*\n {2}height: 78cqw;/m);
  });

  it('gives the phone the proportions of the app’s 393-point screen, at either width of the frame', () => {
    const css = block('src/tokens.css');
    expect(css).toContain('aspect-ratio: 393 / 852');
    expect(css).toContain('--u: calc(284 / 393 * 1px)');
    expect(css).toContain('--u: calc(314 / 393 * 1px)');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('no longer carries the rules of the drawn stage', () => {
    for (const file of ['src/tokens.css', 'theme-pack/tokens.css']) {
      const css = read(file);
      for (const gone of ['.sim-metallic-body', '.phone-glass', '.pedestal-rim', 'ambientBreathing', 'pedestalGlowBreathing']) {
        expect(css, `${file} still has ${gone}`).not.toContain(gone);
      }
    }
  });
});

describe('the one picture left', () => {
  it('is the reader, an embedded WebP small enough to travel inside the runtime', () => {
    expect(APP_READER_IMAGE.startsWith('data:image/webp;base64,')).toBe(true);
    const bytes = bytesOf(APP_READER_IMAGE);
    expect(bytes.subarray(0, 4).toString('ascii'), 'a RIFF container').toBe('RIFF');
    expect(bytes.subarray(8, 12).toString('ascii'), 'a WebP picture').toBe('WEBP');
    expect(bytes.length, `${bytes.length} bytes`).toBeLessThan(16 * 1024);
  });

  it('is the one in src/assets (the generated module is up to date)', () => {
    expect(bytesOf(APP_READER_IMAGE).equals(readFileSync(path.join(themeRoot, 'src/assets/app-reader.webp')))).toBe(true);
  });

  it('is the only picture: the cards are drawn, and the theme carries no other bitmap', () => {
    expect(read('src/lib/embedded-images.ts').match(/^export const [A-Z_]+ =/gm)).toEqual(['export const APP_READER_IMAGE =']);
    expect(read('scripts/embed-assets.mjs').match(/^ {2}\['[a-z0-9-]+\.webp'/gm)).toEqual(["  ['app-reader.webp'"]);
  });
});

describe('the hero\u2019s card is drawn', () => {
  it('is the Bluetooth card on its black podium, named for screen readers, and nothing in the stage is a picture', () => {
    const { container } = render(<HomePage locale="en" />);
    const art = hero(container);
    expect(art?.getAttribute('data-kind')).toBe('bluetooth');
    expect(art?.getAttribute('data-tone')).toBe('black');
    expect(art?.getAttribute('role')).toBe('img');
    expect(art?.getAttribute('aria-label')).toBe('The BOKMOO Bluetooth eSIM card standing on a black and gold podium');
    expect(art?.querySelector('.bokmoo-hero-card-face'), 'the printed face, a box').toBeTruthy();
    expect(art?.querySelector('.bokmoo-hero-card-podium'), 'the podium, boxes').toBeTruthy();
    expect(container.querySelector('[data-purpose="hero-card"] img')).toBeNull();
  });

  it('prints what the card prints: the brand\u2019s mark and wordmark, the Bluetooth rune, the SIM holder with its chip, the two lines', () => {
    const { container } = render(<HeroCardArt label="card" />);
    const art = container.querySelector('[data-purpose="card-art"]')!;
    for (const d of MARK.paths) expect(art.querySelector(`path[d="${d}"]`), 'the mark, as the brand draws it').toBeTruthy();
    for (const d of LETTERS.paths) expect(art.querySelector(`path[d="${d}"]`), 'a letter of the wordmark').toBeTruthy();
    expect([...art.querySelectorAll('path[d^="M489.7 84"]')], 'the Bluetooth mark, filled as the outline of its strokes').toHaveLength(1);
    const tray = art.querySelector('svg.bokmoo-hero-card-tray')!;
    // The holder and its chip are the design\u2019s own markup (the "late version v1" screen): the outline is five
    // light strokes — open above and below the middle, running out at the chamfered corner bottom-right — and
    // every path is the design\u2019s, to the digit.
    const outline = [...tray.querySelectorAll('path[stroke="#f5f5f5"]')].map((path) => path.getAttribute('d'));
    expect(outline, 'the holder\u2019s outline, five strokes as the design draws it').toEqual([
      'M 28 8 H 118',
      'M 134 8 H 236 A 16 16 0 0 1 252 24 V 68',
      'M 252 84 V 110 L 224 146 H 134',
      'M 118 146 H 28 A 16 16 0 0 1 12 130 V 84',
      'M 12 68 V 24 A 16 16 0 0 1 28 8',
    ]);
    expect([...tray.querySelectorAll('path[stroke-dasharray]')].map((path) => path.getAttribute('d')), 'the SIM outlines, dashed').toEqual([
      'M 46 22 H 178 A 10 10 0 0 1 188 32 V 96 L 168 126 H 46 A 10 10 0 0 1 36 116 V 32 A 10 10 0 0 1 46 22 Z',
      'M 50 26 H 158 A 8 8 0 0 1 166 34 V 86 L 150 110 H 50 A 8 8 0 0 1 42 102 V 34 A 8 8 0 0 1 50 26 Z',
    ]);
    const chip = tray.querySelector('rect[fill^="url(#"]')!;
    expect(chip.getAttribute('width'), 'the chip, 50 by 44').toBe('50');
    expect(chip.getAttribute('height')).toBe('44');
    expect(chip.getAttribute('rx'), 'the chip, the design\u2019s rounding').toBe('7');
    expect(chip.parentElement!.getAttribute('transform'), 'the chip where the design puts it, inside the nano outline').toBe('translate(54, 34)');
    expect([...tray.querySelectorAll('g[transform] > path[stroke="#694e0e"]')].map((path) => path.getAttribute('d')), 'the chip\u2019s pad and feeds').toEqual([
      'M 0 15 H 18 M 0 29 H 18',
      'M 32 15 H 50 M 32 29 H 50',
      'M 18 15 C 18 8 32 8 32 15 V 29 C 32 36 18 36 18 29 Z',
      'M 25 0 V 10 M 25 34 V 44',
      'M 21 19 L 29 25 M 29 19 L 21 25',
    ]);
    expect(textOf(art, '.bokmoo-hero-card-line1')).toBe('YOUR GLOBAL PARTNER.');
    expect(textOf(art, '.bokmoo-hero-card-line2')).toBe('BOKMOO.COM');
  });

  it('gives the plug-in card the white podium and no rune', () => {
    const { container } = render(<CardOnPodium kind="plug-in" label="card" />);
    const art = container.querySelector('svg[data-purpose="card-art"]')!;
    expect(art.getAttribute('data-tone')).toBe('white');
    expect(art.querySelectorAll('path[d^="M489.7 84"]')).toHaveLength(0);
    expect(art.querySelector('rect[transform], rect[x="1.2"]'), 'the printed face is there all the same').toBeTruthy();
  });

  it('names its gradients and clips apart for every card on the page', () => {
    const { container } = render(<HomePage locale="en" />);
    const ids = [...container.querySelectorAll('svg[data-purpose="card-art"] [id], .bokmoo-hero-card [id]')].map((node) => node.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size, 'no id is used twice').toBe(ids.length);
    for (const node of container.querySelectorAll('svg[data-purpose="card-art"] [fill^="url(#"], svg[data-purpose="card-art"] [stroke^="url(#"], svg[data-purpose="card-art"] [clip-path^="url(#"], svg[data-purpose="card-art"] [filter^="url(#"], .bokmoo-hero-card [fill^="url(#"], .bokmoo-hero-card [stroke^="url(#"], .bokmoo-hero-card [clip-path^="url(#"], .bokmoo-hero-card [filter^="url(#"]')) {
      const ref = (node.getAttribute('fill') ?? node.getAttribute('stroke') ?? node.getAttribute('clip-path') ?? node.getAttribute('filter'))!.slice(5, -1);
      expect(ids, `${node.tagName} refers to ${ref}`).toContain(ref);
    }
  });
});

describe('the bundle that ships', () => {
  // The storefront does not read src/: it loads theme-pack/runtime/theme-runtime.js, a bundle built from
  // src (build-theme-runtime.mjs) with the whole stylesheet inlined. A change to src that is not followed by
  // a rebuild reaches no storefront - two earlier versions of the theme shipped a bundle older than their
  // source. So the artifact itself is run here, the way the storefront runs it, with the host's React on
  // the bridge, and the hero is rendered through it.
  const require = createRequire(import.meta.url);
  const runBundle = () => {
    // The bundle reaches the page through the browser's own globals (document, window, requestAnimationFrame),
    // so it runs in a context that carries them: a copy of this test's global, plus the host bridge the
    // storefront provides. The stylesheet it injects is caught from the style element it creates.
    const injected: Record<string, string> = {};
    const realCreateElement = document.createElement.bind(document);
    const host = (globalThis as { __JIFFOO_THEME_HOST__?: unknown }).__JIFFOO_THEME_HOST__;
    Object.assign(globalThis, { __JIFFOO_THEME_HOST__: { React, jsxRuntime: require('react/jsx-runtime') } });
    const realGetElementById = document.getElementById.bind(document);
    document.getElementById = (id: string) => (id === 'bokmoo-runtime-tokens' ? null : realGetElementById(id));
    document.createElement = ((tag: string) => {
      const element = realCreateElement(tag);
      if (tag === 'style') {
        Object.defineProperty(element, 'textContent', {
          get: () => injected.tokens ?? '',
          set: (value: string) => { injected.tokens = value; },
        });
      }
      return element;
    }) as typeof document.createElement;
    // the home page reads the URL's hash on mount (it scrolls to #hardware when the page arrives with it),
    // so the window the bundle sees is this test's window with a location of its own
    const runtimeWindow = { location: { hash: '' } } as Record<string, unknown>;
    const sandbox: Record<string, unknown> = { ...globalThis, window: runtimeWindow, document, console };
    sandbox.globalThis = sandbox;
    try {
      vm.runInNewContext(read('theme-pack/runtime/theme-runtime.js'), sandbox, { filename: 'theme-runtime.js' });
    } finally {
      document.getElementById = realGetElementById;
      document.createElement = realCreateElement;
      Object.assign(globalThis, { __JIFFOO_THEME_HOST__: host });
    }
    const head = document.head.querySelector('style#bokmoo-runtime-tokens');
    head?.remove();
    return { css: injected.tokens, runtime: runtimeWindow.__JIFFOO_THEME_RUNTIME__ as { meta?: Record<string, string>; components?: Record<string, unknown> } };
  };

  it('carries the source it was built from: the stylesheet inlined is the source stylesheet, and the version is the manifest\u2019s', () => {
    const { css, runtime } = runBundle();
    expect(typeof css, 'the bundle injects its tokens').toBe('string');
    expect(css, 'the bundle is built from this source - rebuild it with build:theme-runtime').toBe(read('src/tokens.css'));
    expect(runtime?.meta?.version).toBe(JSON.parse(read('theme-pack/theme.json')).version);
  });

  it('renders the hero\u2019s card through the bundle, as the storefront gets it', () => {
    const { runtime } = runBundle();
    const BundledHomePage = runtime?.components?.HomePage as React.ComponentType<{ locale?: string }> | undefined;
    expect(BundledHomePage, 'the bundle exports its home page').toBeTruthy();
    const Page = BundledHomePage!;
    const { container } = render(<Page locale="en" />);
    const art = hero(container);
    expect(art?.getAttribute('role')).toBe('img');
    expect(art?.querySelector('.bokmoo-hero-card-face'), 'the card face').toBeTruthy();
    expect(art?.querySelector('svg.bokmoo-hero-card-tray rect[fill^="url(#"]'), 'the chip').toBeTruthy();
    expect(textOf(art!, '.bokmoo-hero-card-line1')).toBe('YOUR GLOBAL PARTNER.');
    expect(container.querySelector('[data-purpose="hero-card"] img'), 'no picture in the hero').toBeNull();
  });
});

describe('the phone shows the app’s card page', () => {
  it('reads as the page, top to bottom', () => {
    const { container } = render(<HomePage locale="en" />);
    const page = phone(container);

    expect(textOf(page, '.bokmoo-phone-nav-title')).toBe('My eSIM Card');
    expect(textOf(page, '.bokmoo-phone-tag')).toBe('Smart eSIM Card');
    expect(textOf(page, '.bokmoo-phone-brand')).toBe('BOKMOO');
    expect(textOf(page, '.bokmoo-phone-eid > span')).toBe('EID 88888888888888888888888888888888');
    expect(textOf(page, '.bokmoo-phone-state')).toBe('Connected');
    expect(textOf(page, '.bokmoo-phone-metric-value')).toBe('eSIM-BLE-000000');
    expect(page.querySelectorAll('.bokmoo-phone-metric-label')).toHaveLength(2);
    expect(textOf(page, '.bokmoo-phone-list-title')).toBe('eSIM list (5)');
    expect(textOf(page, '.bokmoo-phone-add')).toBe('+ Add eSIM');
    expect(textOf(page, '.bokmoo-phone-row-name')).toBe('Tigo');
    expect(textOf(page, '.bokmoo-phone-close')).toBe('Close');
    expect(textOf(page, '.bokmoo-phone-sheet-title')).toContain('Download eSIM to the Smart eSIM Card');

    const steps = [...page.querySelectorAll('.bokmoo-phone-step')];
    expect(steps.map((step) => textOf(step, 'span:last-child'))).toEqual([
      'Prepare the eSIM card',
      'Connect to the download server',
      'Verify the card and server',
      'Download the eSIM profile',
      'Write and finish installing',
    ]);
    expect(steps.map((step) => step.getAttribute('data-state'))).toEqual(['done', 'done', 'done', 'done', 'active']);
    expect(page.querySelector('.bokmoo-phone-reader')).toBeTruthy();
  });

  it('says it in the storefront’s language', () => {
    const { container } = render(<HomePage locale="zh-Hans" />);
    const page = phone(container);
    expect(textOf(page, '.bokmoo-phone-nav-title')).toBe('我的 eSIM 卡片');
    expect(textOf(page, '.bokmoo-phone-sheet-title')).toBe('下载 eSIM 到智能 eSIM 卡');
    expect(textOf(page, '.bokmoo-phone-step:last-child span:last-child')).toBe('写入并完成安装');
    expect(hero(container)?.getAttribute('aria-label')).toBe('BOKMOO 蓝牙 eSIM 卡立在黑金圆台上');
  });

  it('is a picture of the app: nothing in it takes input, and it names itself for screen readers', () => {
    const { container } = render(<HomePage locale="en" />);
    const page = phone(container);
    expect(page.querySelector('.bokmoo-phone')?.getAttribute('role')).toBe('img');
    expect(page.querySelector('.bokmoo-phone')?.getAttribute('aria-label')).toMatch(/downloading an eSIM onto the Smart eSIM Card/);
    expect(page.querySelectorAll('button, input, select, textarea, a, [tabindex]')).toHaveLength(0);
  });

  it('shows no real device identifier', () => {
    // the reader that used to stand in the phone was a real one's Bluetooth name; the identifiers of the
    // screenshot the page was drawn from are not here either
    const { container } = render(<HomePage locale="en" />);
    const text = phone(container).textContent ?? '';
    for (const real of ['BF4FDA5A', '89049032000001000000317187856471']) expect(text, real).not.toContain(real);
  });
});
