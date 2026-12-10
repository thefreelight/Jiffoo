import type { ActiveTheme } from './types';

function isBuiltinFallbackSlug(slug?: string | null): boolean {
  return slug === 'builtin-default' || slug === 'default';
}

/**
 * Whether a theme's files are fetched at all.
 *
 * This rule lives apart from the rest of the rendering rules on purpose:
 * those import the theme registry, which pulls in every theme's components,
 * so a server component cannot import them. This file imports nothing but a
 * type, and `rendering-mode` re-exports the rule for the modules that already
 * take it from there.
 */
export function shouldLoadThemePackResources(
  activeTheme: ActiveTheme | null,
  previewSlug?: string,
): boolean {
  if (!activeTheme) {
    return false;
  }

  if (previewSlug) {
    return true;
  }

  if (activeTheme.source === 'builtin') {
    return false;
  }

  // Older API deployments may omit `source` for the builtin default theme.
  if (isBuiltinFallbackSlug(activeTheme.slug)) {
    return false;
  }

  return true;
}
