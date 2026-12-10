import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Only the API client is replaced. The theme loader is the real one, so the
// path walked here is the browser's: the provider, the loader's last-known-good
// store in localStorage, and the fallback a failed lookup takes.
const apiMocks = vi.hoisted(() => ({
  getActiveTheme: vi.fn(),
}));

vi.mock('@/lib/api', () => ({
  themesApi: {
    getActiveTheme: apiMocks.getActiveTheme,
  },
}));

import { clearCache } from '@/lib/theme-pack/loader';
import { ThemePackProvider, useThemePack } from '@/lib/theme-pack/runtime';
import type { ActiveTheme } from '@/lib/theme-pack/types';

const LAST_GOOD_ACTIVE_THEME_KEY = 'jiffoo:theme-pack:last-good-active-theme';
const THEMES = '/extensions/themes/shop/.versions';

// The theme the page hands over: what the store context names.
const SERVER_THEME: ActiveTheme = {
  slug: 'bokmoo',
  version: '1.1.88',
  source: 'official-market',
  config: {},
  activatedAt: '',
};

function RuntimeProbe() {
  const { activeTheme, isLoading, error } = useThemePack();

  return (
    <div>
      <span data-testid="loading">{String(isLoading)}</span>
      <span data-testid="error">{error?.message || ''}</span>
      <span data-testid="slug">{activeTheme?.slug || ''}</span>
    </div>
  );
}

describe('ThemePackProvider starting from the server-handed theme', () => {
  beforeEach(() => {
    clearCache();
    window.localStorage.removeItem(LAST_GOOD_ACTIVE_THEME_KEY);
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Any installed pack's manifest is there to be read; anything else is not.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const { pathname } = new URL(String(input), 'http://localhost');
        const pack = new RegExp(`^${THEMES.replace(/\./g, '\\.')}/([a-z0-9-]+)/([0-9.]+)/theme\\.json$`).exec(pathname);
        if (!pack) return new Response('not found', { status: 404 });
        return new Response(
          JSON.stringify({ schemaVersion: 1, slug: pack[1], name: pack[1], version: pack[2], target: 'shop', entry: {} }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    window.localStorage.removeItem(LAST_GOOD_ACTIVE_THEME_KEY);
  });

  it('starts without asking, is asked about the theme once it is on screen, and keeps it when a later lookup fails', async () => {
    // The endpoint agrees with the theme the page started from.
    apiMocks.getActiveTheme.mockResolvedValueOnce({ success: true, data: { ...SERVER_THEME } });

    render(
      <ThemePackProvider serverActiveTheme={SERVER_THEME}>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    });
    await waitFor(() => {
      expect(apiMocks.getActiveTheme).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });
    expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    expect(JSON.parse(window.localStorage.getItem(LAST_GOOD_ACTIVE_THEME_KEY) || 'null')).toMatchObject({
      slug: 'bokmoo',
      version: '1.1.88',
    });

    // Returning to the tab looks the theme up again, and this time the endpoint fails.
    apiMocks.getActiveTheme.mockResolvedValueOnce({ success: false, error: { message: 'timeout of 10000ms exceeded' } });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      expect(apiMocks.getActiveTheme).toHaveBeenCalledTimes(2);
    });
    await waitFor(() => {
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });
    expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    expect(screen.getByTestId('error').textContent).toBe('');
  });

  it('goes with the endpoint when it names another theme than the page started from', async () => {
    apiMocks.getActiveTheme.mockResolvedValueOnce({
      success: true,
      data: { ...SERVER_THEME, slug: 'esim', version: '0.0.33' },
    });

    render(
      <ThemePackProvider serverActiveTheme={SERVER_THEME}>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('slug').textContent).toBe('esim');
    });
    await waitFor(() => {
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });
    expect(screen.getByTestId('error').textContent).toBe('');
    expect(JSON.parse(window.localStorage.getItem(LAST_GOOD_ACTIVE_THEME_KEY) || 'null')).toMatchObject({
      slug: 'esim',
      version: '0.0.33',
    });
  });
});
