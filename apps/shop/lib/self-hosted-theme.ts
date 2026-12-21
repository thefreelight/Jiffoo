import 'server-only';
import { cache } from 'react';
import { themeTokenStyle } from 'shared/src/extensions/theme-css';
import type { ThemeDarkTokens, ThemeTokens } from 'shared/src/extensions/theme-contract';
import { buildServerApiUrl } from './server-api-url';
import type { CoreThemeLayout } from './core-theme-layout';

type CoreTheme = {
  slug: string;
  tokens: ThemeTokens;
  darkTokens?: ThemeDarkTokens;
  copy: Record<string, string>;
  layout: CoreThemeLayout;
  fonts: Array<{ id: string; family: string; url: string; weight: number; style: string }>;
};

const readSelfHostedTheme = cache(async (language: string): Promise<CoreTheme | null> => {
  const url = await buildServerApiUrl(`/store/theme?target=shop&locale=${language}`);
  const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Unable to read the Core theme: ${response.status}`);
  const result = await response.json() as { success: boolean; data: CoreTheme };
  return result.success ? result.data : null;
});

export function getSelfHostedTheme(locale: string) {
  const language = locale === 'zh-Hans' || locale === 'zh-Hant' ? locale : 'en';
  return readSelfHostedTheme(language).catch((error: unknown) => {
    console.error('[Core theme]', error);
    return null;
  });
}

export function selfHostedThemeCss(theme: CoreTheme): string {
  const fonts = theme.fonts.filter(font =>
    /^\/api\/v1\/themes\/[a-z0-9-]+\/[a-f0-9]{64}\/fonts\/[A-Za-z0-9_./-]+\.woff2?$/.test(font.url) &&
    !font.url.includes('..') && /^[A-Za-z][A-Za-z0-9 -]{0,99}$/.test(font.family) &&
    Number.isInteger(font.weight) && font.weight >= 100 && font.weight <= 900 &&
    (font.style === 'normal' || font.style === 'italic'),
  );
  const fontRules = fonts.map(font => `@font-face{font-family:"${font.family}";src:url("${font.url}");font-weight:${font.weight};font-style:${font.style};font-display:swap}`).join('\n');
  const tokens = themeTokenStyle('shop', theme.tokens, theme.darkTokens, id => fonts.find(font => font.id === id)?.family)
    .replace(/:root\[data-color-mode="dark"\]/g, ':root.dark');
  return `${fontRules}\n${tokens}\n:root {
    --jf-bg-main: var(--shop-core-ground);
    --jf-bg-card: var(--shop-core-raised);
    --jf-primary: var(--shop-extras-primary);
    --jf-text-main: var(--shop-core-foreground);
    --jf-text-muted: var(--shop-core-muted);
    --jf-border: var(--shop-core-border);
    --theme-color-primary: var(--shop-extras-primary);
    --radius: var(--shop-core-radius-control);
  }
  body { font-family: var(--shop-core-font-body); }
  h1, h2, h3, h4, h5, h6 { font-family: var(--shop-core-font-heading); }`;
}
