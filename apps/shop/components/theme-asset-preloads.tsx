/**
 * Names the active theme's first files in the page, so the browser fetches
 * them with the page's scripts instead of one after another later (see
 * lib/theme-asset-hints). Rendered on the server; ReactDOM turns each call
 * into a `preload` link the browser acts on.
 */
import { Suspense } from 'react';
import { preload } from 'react-dom';
import { buildThemeAssetHints, resolveThemeAssetHints, type ThemeAssetHints } from '@/lib/theme-asset-hints';
import type { ActiveTheme } from '@/lib/theme-pack/types';

export function ThemeAssetPreloads({ hints }: { hints: ThemeAssetHints }) {
  // The manifest is read with `fetch`, so the preload has to be requested the
  // same way (same-origin credentials) or the browser would fetch it twice.
  preload(hints.manifestUrl, { as: 'fetch', crossOrigin: 'anonymous' });
  if (hints.tokensCssUrl) {
    preload(hints.tokensCssUrl, { as: 'style' });
  }
  if (hints.runtimeJsUrl) {
    preload(hints.runtimeJsUrl, { as: 'script' });
  }
  return null;
}

/**
 * The stylesheet and the runtime, which only the theme's manifest names. The
 * manifest is read on the server, and the page is not held back for it: the
 * page goes out with the manifest's own address, and these two follow as soon
 * as the read is done — while the browser is still downloading the page's
 * scripts, which is when they are needed.
 */
async function ThemeAssetPreloadsWhenRead({ activeTheme }: { activeTheme: ActiveTheme }) {
  const hints = await resolveThemeAssetHints(activeTheme);
  return <ThemeAssetPreloads hints={hints} />;
}

/**
 * The preloads for the active theme: what the page already knows about its
 * files, and the rest as soon as its manifest has been read.
 * `manifest` is the theme's manifest when the page already read it, and
 * `undefined` when it has not.
 */
export function ThemeAssetPreloadsForTheme({
  activeTheme,
  manifest,
}: {
  activeTheme: ActiveTheme;
  manifest?: Record<string, unknown> | null;
}) {
  return (
    <>
      <ThemeAssetPreloads hints={buildThemeAssetHints(activeTheme, manifest ?? null)} />
      {manifest === undefined ? (
        <Suspense fallback={null}>
          <ThemeAssetPreloadsWhenRead activeTheme={activeTheme} />
        </Suspense>
      ) : null}
    </>
  );
}
