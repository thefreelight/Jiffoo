import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { HomePage } from '@shop-themes/bokmoo/src/components/HomePage';
import { APP_READER_IMAGE } from '@shop-themes/bokmoo/src/lib/embedded-images';
import { CardOnPodium } from '@shop-themes/bokmoo/src/components/CardArt';
import { LETTERS, MARK, SITE_LINE, TAGLINE } from '@shop-themes/bokmoo/src/lib/card-art';

// The home page's stage (2026-11-29, bokmoo 1.1.76; the card drawn in code 2026-11-30, bokmoo 1.1.77). The
// hero's card used to be drawn in CSS, 340 × 390 — squat next to the real 42 × 54 mm card — on a pedestal put
// together from two outlined ellipses and a rectangle, and it did not line up. Then it was the product render
// as a picture, cut out and carried inside the runtime. It is now drawn again, properly this time: the
// printed face as outlines taken from the brand's own files (CardArt, lib/card-art.ts), standing on its
// podium — sharp at any size, and a few kilobytes where the picture was over a hundred. The phone used to
// show a panel and three list rows; it now shows the app's card page as the app draws it, the sheet that
// downloads an eSIM onto the card included.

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
const hero = (container: HTMLElement) => container.querySelector<SVGSVGElement>('[data-purpose="hero-card"] svg[data-purpose="card-art"]');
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
    expect(art?.getAttribute('viewBox')).toBe('0 0 972 1046');
    expect(container.querySelector('[data-purpose="hero-card"] img')).toBeNull();
  });

  it('prints what the card prints: the brand\u2019s mark and wordmark, the Bluetooth rune, the SIM holder with its chip, the two lines', () => {
    const { container } = render(<CardOnPodium kind="bluetooth" label="card" />);
    const art = container.querySelector('svg[data-purpose="card-art"]')!;
    for (const d of MARK.paths) expect(art.querySelector(`path[d="${d}"]`), 'the mark, as the brand draws it').toBeTruthy();
    for (const d of LETTERS.paths) expect(art.querySelector(`path[d="${d}"]`), 'a letter of the wordmark').toBeTruthy();
    expect(art.querySelector(`path[d="${TAGLINE.path}"]`)).toBeTruthy();
    expect(art.querySelector(`path[d="${SITE_LINE.path}"]`)).toBeTruthy();
    expect([...art.querySelectorAll('path[d^="M489.7 84"]')], 'the Bluetooth mark, filled as the outline of its strokes').toHaveLength(1);
    expect([...art.querySelectorAll('path[d^="M68 347"]')], 'the SIM holder\u2019s groove').toHaveLength(2);
    expect([...art.querySelectorAll('rect[stroke-dasharray]')], 'the SIM outlines, dashed').toHaveLength(1);
    expect(art.querySelector('rect[fill^="url(#"][stroke="#7a5a16"]'), 'the chip').toBeTruthy();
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
    const ids = [...container.querySelectorAll('svg[data-purpose="card-art"] [id]')].map((node) => node.id);
    expect(ids.length).toBeGreaterThan(10);
    expect(new Set(ids).size, 'no id is used twice').toBe(ids.length);
    for (const node of container.querySelectorAll('svg[data-purpose="card-art"] [fill^="url(#"], svg[data-purpose="card-art"] [stroke^="url(#"], svg[data-purpose="card-art"] [clip-path^="url(#"], svg[data-purpose="card-art"] [filter^="url(#"]')) {
      const ref = (node.getAttribute('fill') ?? node.getAttribute('stroke') ?? node.getAttribute('clip-path') ?? node.getAttribute('filter'))!.slice(5, -1);
      expect(ids, `${node.tagName} refers to ${ref}`).toContain(ref);
    }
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
