import React from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThemeConfig } from 'shared/src/types/theme';
import { HomePage } from '@shop-themes/bokmoo/src/components/HomePage';
import { PromoFilm } from '@shop-themes/bokmoo/src/components/PromoFilm';
import { resolveBokmooSiteConfig } from '@shop-themes/bokmoo/src/site';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const themeRoot = path.resolve(__dirname, '../../../../packages/shop-themes/bokmoo');
const FILM = '/extensions/media/promo/v6/en';

const band = (node: HTMLElement) => node.querySelector('[data-purpose="promo-film"]');
const videoOf = (node: HTMLElement) => node.querySelector('video')!;
const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => undefined);
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('inline playback', () => {
  it('plays muted immediately on HomePage with no trigger, dialog or scroll required', () => {
    const { container } = render(<HomePage locale="en" />);
    const video = band(container)!.querySelector('video')!;
    expect(container.querySelector('[data-purpose="watch-film-trigger"],[data-purpose="promo-film-modal"]')).toBeNull();
    expect(video.getAttribute('src')).toBe(FILM + '/bokmoo-promo-1080p-muted.mp4');
    expect(video.muted && video.loop && video.playsInline).toBe(true);
    expect(play.mock.instances).toContain(video);
  });

  it('uses the 1080p loop on mobile and resets when the locale changes', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('max-width') }));
    const { container, rerender } = render(<PromoFilm locale="en" />);
    expect(videoOf(container).src).toContain('/en/bokmoo-promo-1080p-muted.mp4');
    rerender(<PromoFilm locale="zh-Hans" />);
    expect(videoOf(container).src).toContain('/zh-Hans/bokmoo-promo-1080p-muted.mp4');
    expect(container.querySelector('[aria-label="开启声音"]')).toBeTruthy();
  });

  it('does not interrupt playback when the host refreshes settings', () => {
    const { rerender } = render(<PromoFilm locale="en" />);
    for (let i = 0; i < 5; i++) rerender(<PromoFilm locale="en" config={{ site: {} } as ThemeConfig} />);
    expect(load).toHaveBeenCalledTimes(1);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('continues at the same time on unmute and keeps the narrated file on mute', () => {
    const { container, getByLabelText } = render(<PromoFilm locale="en" />);
    const video = videoOf(container);
    fireEvent.playing(video);
    video.currentTime = 8;
    fireEvent.click(getByLabelText('Unmute'));
    expect(video.src).toContain('bokmoo-promo-1080p.mp4');
    expect(video.muted).toBe(false);
    video.currentTime = 0;
    fireEvent.loadedMetadata(video);
    expect(video.currentTime).toBe(8);
    fireEvent.click(getByLabelText('Mute'));
    expect(video.muted).toBe(true);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('pauses, resumes and requests fullscreen on the inline frame', () => {
    const { container, getByLabelText } = render(<PromoFilm locale="en" />);
    const video = videoOf(container);
    fireEvent.playing(video);
    fireEvent.click(getByLabelText('Pause'));
    expect(pause).toHaveBeenCalled();
    fireEvent.pause(video);
    fireEvent.click(getByLabelText('Play'));
    expect(play).toHaveBeenCalledTimes(2);
    const request = vi.fn();
    video.parentElement!.requestFullscreen = request;
    fireEvent.click(getByLabelText('Fullscreen'));
    expect(request).toHaveBeenCalledOnce();
  });

  it('expands the same video when native fullscreen is denied and exits with Escape', async () => {
    const { container, getByLabelText } = render(<PromoFilm locale="en" />);
    const video = videoOf(container);
    const frame = video.parentElement!;
    frame.requestFullscreen = vi.fn().mockRejectedValue(new Error('not allowed'));
    await act(async () => { fireEvent.click(getByLabelText('Fullscreen')); });
    expect(frame.hasAttribute('data-expanded')).toBe(true);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(frame.hasAttribute('data-expanded')).toBe(false);
    expect(videoOf(container)).toBe(video);
    expect(load).toHaveBeenCalledOnce();
  });

  it.each(['motion', 'data'])('waits for manual playback for reduced %s', mode => {
    vi.stubGlobal('matchMedia', (q: string) => ({matches: mode === 'motion' && q.includes('reduced-motion')}));
    vi.stubGlobal('navigator', {connection: {saveData: mode === 'data'}});
    const { container, getByLabelText } = render(<PromoFilm locale="en" />);
    expect(videoOf(container).hasAttribute('src')).toBe(false);
    expect(play).not.toHaveBeenCalled();
    fireEvent.click(getByLabelText('Play'));
    expect(play).toHaveBeenCalledOnce();
  });

  it('keeps the poster and inline controls if autoplay is denied', async () => {
    play.mockRejectedValueOnce(new Error('NotAllowedError'));
    const { container, getByLabelText } = render(<PromoFilm locale="en" />);
    await act(async () => {});
    expect(videoOf(container).poster).toContain('poster');
    fireEvent.click(getByLabelText('Play'));
    expect(play).toHaveBeenCalledTimes(2);
  });
});

describe('the settings', () => {
  const site = (values: Record<string, string>) => ({ site: values }) as unknown as ThemeConfig;

  it('carry the defaults when nothing is set', () => {
    expect(resolveBokmooSiteConfig(undefined, 'en').promoFilm).toEqual({
      poster: `${FILM}/bokmoo-promo-poster-1280.jpg`,
      posterLarge: `${FILM}/bokmoo-promo-poster-1920.jpg`,
      muted: `${FILM}/bokmoo-promo-1080p-muted.mp4`,
      mutedSmall: `${FILM}/bokmoo-promo-1080p-muted.mp4`,
      sound: `${FILM}/bokmoo-promo-1080p.mp4`,
    });
  });

  it('let the owner point at another cut, or turn the film off', () => {
    const own = resolveBokmooSiteConfig(site({ promoPoster: 'https://cdn.example/film.jpg', promoSoundVideo: 'https://cdn.example/film.mp4' }), 'en').promoFilm;
    expect(own).toMatchObject({ poster: 'https://cdn.example/film.jpg', posterLarge: 'https://cdn.example/film.jpg', muted: `${FILM}/bokmoo-promo-1080p-muted.mp4`, sound: 'https://cdn.example/film.mp4' });

    expect(resolveBokmooSiteConfig(site({ promoPoster: ' none ' }), 'en').promoFilm).toBeNull();
    const { container } = render(<PromoFilm locale="en" config={site({ promoPoster: 'none' })} />);
    expect(band(container)).toBeNull();
  });

  it('resolves each of the seven storefront languages to its own localized v6 video and poster, even when defaultConfig or legacy v5 values are present', () => {
    const cases: Array<[string, string]> = [
      ['en', 'en'],
      ['zh-Hans', 'zh-Hans'],
      ['zh-CN', 'zh-Hans'],
      ['zh-Hant', 'zh-Hant'],
      ['zh-TW', 'zh-Hant'],
      ['ja', 'ja'],
      ['ko', 'ko'],
      ['fr', 'fr'],
      ['de', 'de'],
    ];
    for (const [inputLocale, expectedDir] of cases) {
      const mergedDefault = site({
        promoPoster: '/extensions/media/promo/v6/en/bokmoo-promo-poster-1280.jpg',
        promoMutedVideo: '/extensions/media/promo/v6/en/bokmoo-promo-1080p-muted.mp4',
        promoMutedVideoSmall: '/extensions/media/promo/v6/en/bokmoo-promo-720p-muted.mp4',
        promoSoundVideo: '/extensions/media/promo/v6/en/bokmoo-promo-1080p.mp4',
      });
      expect(resolveBokmooSiteConfig(mergedDefault, inputLocale).promoFilm, inputLocale).toEqual({
        poster: `/extensions/media/promo/v6/${expectedDir}/bokmoo-promo-poster-1280.jpg`,
        posterLarge: `/extensions/media/promo/v6/${expectedDir}/bokmoo-promo-poster-1920.jpg`,
        muted: `/extensions/media/promo/v6/${expectedDir}/bokmoo-promo-1080p-muted.mp4`,
        mutedSmall: `/extensions/media/promo/v6/${expectedDir}/bokmoo-promo-1080p-muted.mp4`,
        sound: `/extensions/media/promo/v6/${expectedDir}/bokmoo-promo-1080p.mp4`,
      });
    }
    const legacyV5 = site({
      promoPoster: '/extensions/media/promo/v5/bokmoo-promo-poster-1280.jpg',
      promoSoundVideo: '/extensions/media/promo/v5/bokmoo-promo-1080p.mp4',
    });
    expect(resolveBokmooSiteConfig(legacyV5, 'ja').promoFilm?.sound).toBe('/extensions/media/promo/v6/ja/bokmoo-promo-1080p.mp4');
  });

  it('are offered by the settings schema, with the same defaults', () => {
    const schema = JSON.parse(readFileSync(path.join(themeRoot, 'theme-pack/schemas/settings.schema.json'), 'utf8'));
    const properties = schema.properties.site.properties;
    expect(properties.promoPoster.default).toBe(`${FILM}/bokmoo-promo-poster-1280.jpg`);
    expect(properties.promoMutedVideo.default).toBe(`${FILM}/bokmoo-promo-1080p-muted.mp4`);
    expect(properties.promoMutedVideoSmall.default).toBe(`${FILM}/bokmoo-promo-1080p-muted.mp4`);
    expect(properties.promoSoundVideo.default).toBe(`${FILM}/bokmoo-promo-1080p.mp4`);
  });

  it('are the same in every file that states them', () => {
    // The defaults are written out three times by hand: in the theme definition (index.ts), in the copy the
    // published runtime bundle is built from (runtime.ts), and in the settings schema. A new cut must reach
    // all three, or the admin would offer one address while the page played another.
    const expected = {
      promoPoster: `${FILM}/bokmoo-promo-poster-1280.jpg`,
      promoMutedVideo: `${FILM}/bokmoo-promo-1080p-muted.mp4`,
      promoMutedVideoSmall: `${FILM}/bokmoo-promo-1080p-muted.mp4`,
      promoSoundVideo: `${FILM}/bokmoo-promo-1080p.mp4`,
    };
    for (const file of ['src/index.ts', 'src/runtime.ts']) {
      const source = readFileSync(path.join(themeRoot, file), 'utf8');
      for (const [key, value] of Object.entries(expected)) {
        expect(source, `${file} ${key}`).toContain(`${key}: '${value}'`);
      }
      // and no address of an earlier cut is left behind
      expect(source, `${file} still names an earlier cut`).not.toMatch(/promo\/v[0-5]\//);
    }
  });
});

describe('the band’s stylesheet', () => {
  const start = '/* >>> Promo film';
  const end = '/* <<< Promo film end */\n';
  const block = (file: string) => {
    const source = readFileSync(path.join(themeRoot, file), 'utf8');
    const at = source.indexOf(start);
    const until = source.indexOf(end, at);
    return source.slice(at, until + end.length);
  };

  it('is the same block in both stylesheets', () => {
    expect(block('src/tokens.css')).toBe(block('theme-pack/tokens.css'));
  });

  it('styles every class the band uses', () => {
    const component = readFileSync(path.join(themeRoot, 'src/components/PromoFilm.tsx'), 'utf8');
    const css = block('src/tokens.css');
    const classes = new Set([...component.matchAll(/\bbokmoo-film[a-z-]*\b/g)].map((match) => match[0]));
    expect(classes).toContain('bokmoo-film-controls');
    for (const className of classes) {
      expect(css, className).toContain(`.${className}`);
    }
  });
});
