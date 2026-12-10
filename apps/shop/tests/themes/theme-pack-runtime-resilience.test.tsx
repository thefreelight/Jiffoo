import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  fetchActiveTheme: vi.fn(),
  fetchThemeManifest: vi.fn(),
  fetchPageTemplate: vi.fn(),
  rememberActiveTheme: vi.fn(),
}));

vi.mock('@/lib/theme-pack/loader', () => ({
  fetchActiveTheme: mocks.fetchActiveTheme,
  fetchThemeManifest: mocks.fetchThemeManifest,
  fetchPageTemplate: mocks.fetchPageTemplate,
  rememberActiveTheme: mocks.rememberActiveTheme,
  getTokensCssUrl: vi.fn(() => null),
  resolveAssetUrl: vi.fn((slug: string, assetPath: string) => `/themes/${slug}/${assetPath}`),
  clearThemeCache: vi.fn(),
}));

import type { ActiveTheme } from '@/lib/theme-pack/types';
import { ThemePackProvider, useThemePack } from '@/lib/theme-pack/runtime';

const ACTIVE_THEME = {
  slug: 'bokmoo',
  version: '1.1.6',
  source: 'official-market',
  type: 'pack',
  config: {},
  activatedAt: '2026-09-01T00:00:00.000Z',
};

// The theme the page hands over, typed as the provider takes it.
const SERVER_THEME: ActiveTheme = {
  slug: 'bokmoo',
  version: '1.1.6',
  source: 'official-market',
  config: {},
  activatedAt: '',
};

const MANIFEST = {
  schemaVersion: 1,
  slug: 'bokmoo',
  name: 'Bokmoo',
  version: '1.1.6',
  target: 'shop',
  entry: {},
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

describe('ThemePackProvider refresh resilience', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('keeps the rendered theme when a background refresh of the active theme fails', async () => {
    mocks.fetchActiveTheme.mockResolvedValueOnce(ACTIVE_THEME);
    mocks.fetchThemeManifest.mockResolvedValueOnce(MANIFEST);

    render(
      <ThemePackProvider>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    });
    expect(screen.getByTestId('error').textContent).toBe('');

    // Window focus triggers a stale reload (throttled to once per 30s; the
    // ref starts at 0 so the first focus event always reloads).
    mocks.fetchActiveTheme.mockRejectedValueOnce(new Error('timeout of 10000ms exceeded'));
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      expect(mocks.fetchActiveTheme).toHaveBeenCalledTimes(2);
    });

    await waitFor(() => {
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });

    // The last-known-good theme stays active and no error UI is surfaced.
    expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    expect(screen.getByTestId('error').textContent).toBe('');
  });

  it('still surfaces the error state when the very first active theme load fails', async () => {
    mocks.fetchActiveTheme.mockRejectedValueOnce(new Error('timeout of 10000ms exceeded'));

    render(
      <ThemePackProvider>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('error').textContent).toBe('timeout of 10000ms exceeded');
    });

    expect(screen.getByTestId('slug').textContent).toBe('');
  });

  it('applies the refreshed theme when a background reload succeeds', async () => {
    mocks.fetchActiveTheme.mockResolvedValueOnce(ACTIVE_THEME);
    mocks.fetchThemeManifest.mockResolvedValueOnce(MANIFEST);

    render(
      <ThemePackProvider>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    });

    const upgraded = { ...ACTIVE_THEME, version: '1.1.7' };
    mocks.fetchActiveTheme.mockResolvedValueOnce(upgraded);
    mocks.fetchThemeManifest.mockResolvedValueOnce({ ...MANIFEST, version: '1.1.7' });

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      expect(mocks.fetchActiveTheme).toHaveBeenCalledTimes(2);
    });

    await waitFor(() => {
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });
    expect(screen.getByTestId('error').textContent).toBe('');
  });
});

describe('ThemePackProvider with the theme the server handed over', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('starts from it without asking first, is asked about it once it is on screen, and asks first on every later load', async () => {
    mocks.fetchThemeManifest.mockResolvedValue(MANIFEST);
    // The endpoint agrees with the theme the page started from.
    mocks.fetchActiveTheme.mockResolvedValueOnce(SERVER_THEME);

    render(
      <ThemePackProvider serverActiveTheme={SERVER_THEME}>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    });
    // Kept as the last-known-good theme: a later failed lookup has it to fall back on.
    expect(mocks.rememberActiveTheme).toHaveBeenCalledWith(SERVER_THEME);
    await waitFor(() => {
      expect(mocks.fetchActiveTheme).toHaveBeenCalledTimes(1);
    });
    // The starting theme's own files are asked for before the endpoint is asked anything.
    expect(mocks.fetchThemeManifest.mock.invocationCallOrder[0]).toBeLessThan(mocks.fetchActiveTheme.mock.invocationCallOrder[0]);
    expect(mocks.fetchThemeManifest).toHaveBeenCalledTimes(1);
    expect(mocks.fetchThemeManifest).toHaveBeenLastCalledWith('bokmoo', '1.1.6');
    expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    expect(screen.getByTestId('error').textContent).toBe('');

    // A theme switched in the admin shows up on the next load, which asks the endpoint first.
    const switched: ActiveTheme = { ...SERVER_THEME, slug: 'esim', version: '0.0.33' };
    mocks.fetchActiveTheme.mockResolvedValue(switched);
    mocks.fetchThemeManifest.mockResolvedValue({ ...MANIFEST, slug: 'esim', version: '0.0.33' });
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('slug').textContent).toBe('esim');
    });
    expect(mocks.fetchActiveTheme).toHaveBeenCalledTimes(2);
    expect(mocks.fetchThemeManifest).toHaveBeenLastCalledWith('esim', '0.0.33');
  });

  it('goes with the endpoint when it names another theme than the page started from', async () => {
    // The store context was a theme behind: the endpoint names the theme the store has now.
    const switched: ActiveTheme = { ...SERVER_THEME, slug: 'esim', version: '0.0.33' };
    mocks.fetchActiveTheme.mockResolvedValue(switched);
    mocks.fetchThemeManifest.mockImplementation(async (slug: string, version?: string) => ({ ...MANIFEST, slug, version }));

    render(
      <ThemePackProvider serverActiveTheme={SERVER_THEME}>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('slug').textContent).toBe('esim');
    });
    expect(mocks.fetchActiveTheme).toHaveBeenCalledTimes(1);
    expect(mocks.fetchThemeManifest).toHaveBeenLastCalledWith('esim', '0.0.33');
    expect(screen.getByTestId('error').textContent).toBe('');
  });

  it('stays on the theme it started with when the endpoint names the same theme with fields of its own', async () => {
    // Same pack, same version, same kind and configuration, with a field of its own: still the same theme.
    mocks.fetchThemeManifest.mockResolvedValue(MANIFEST);
    mocks.fetchActiveTheme.mockResolvedValue({ ...SERVER_THEME, activatedAt: '2026-09-01T00:00:00.000Z' });

    render(
      <ThemePackProvider serverActiveTheme={SERVER_THEME}>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(mocks.fetchActiveTheme).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    expect(mocks.fetchThemeManifest).toHaveBeenCalledTimes(1);
  });

  it('keeps the theme it started with when the endpoint does not answer', async () => {
    mocks.fetchThemeManifest.mockResolvedValue(MANIFEST);
    mocks.fetchActiveTheme.mockRejectedValue(new Error('timeout of 10000ms exceeded'));

    render(
      <ThemePackProvider serverActiveTheme={SERVER_THEME}>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(mocks.fetchActiveTheme).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    await waitFor(() => {
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });
    expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    expect(screen.getByTestId('error').textContent).toBe('');
  });

  it('keeps the deployment pin over it', async () => {
    mocks.fetchThemeManifest.mockResolvedValue(MANIFEST);
    const pinned: ActiveTheme = { ...SERVER_THEME, slug: 'esim', version: '0.0.33', source: 'installed' };

    render(
      <ThemePackProvider initialActiveTheme={pinned} serverActiveTheme={SERVER_THEME}>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('slug').textContent).toBe('esim');
    });
    // The pin replaces the lookup altogether: the endpoint is not asked, not even afterwards.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(mocks.fetchActiveTheme).not.toHaveBeenCalled();
    expect(mocks.rememberActiveTheme).not.toHaveBeenCalled();
    expect(mocks.fetchThemeManifest).toHaveBeenCalledWith('esim', '0.0.33');
  });

  it('asks the endpoint first when what was handed over is no theme at all', async () => {
    mocks.fetchActiveTheme.mockResolvedValueOnce(ACTIVE_THEME);
    mocks.fetchThemeManifest.mockResolvedValueOnce(MANIFEST);

    render(
      <ThemePackProvider serverActiveTheme={null}>
        <RuntimeProbe />
      </ThemePackProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('slug').textContent).toBe('bokmoo');
    });
    expect(mocks.fetchActiveTheme).toHaveBeenCalledTimes(1);
    expect(mocks.rememberActiveTheme).not.toHaveBeenCalled();
  });
});
