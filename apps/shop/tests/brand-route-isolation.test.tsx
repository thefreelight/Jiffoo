import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import BrandContentPage from '../app/(storefront)/[locale]/[...brandPath]/page';
import { defineBrandPages } from '../lib/brand-pages';
import type { StorefrontBrand } from '../lib/storefront-brand';

const { selection, requireLocale, notFound } = vi.hoisted(() => ({
  selection: {} as { current: StorefrontBrand },
  requireLocale: vi.fn(async (requested: string) => {
    if (requested !== 'en') throw new Error('Unsupported locale');
    return { locale: requested };
  }),
  notFound: vi.fn(() => { throw new Error('Not found'); }),
}));

vi.mock('storefront-build-brand', () => ({
  get storefrontBrand() { return selection.current; },
}));
vi.mock('@/lib/catalog', () => ({ requireLocale }));
vi.mock('next/navigation', () => ({ notFound }));

const page = (brandPath: string[], locale = 'en') => BrandContentPage({ params: Promise.resolve({ locale, brandPath }) });
const render = () => <h1>Synthetic brand download</h1>;

describe('compiled brand-only routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    selection.current = { id: 'synthetic', ContentPages: defineBrandPages([['download/app', render]]) };
  });

  it('renders the exact route only for the selected brand and an admitted locale', async () => {
    expect(renderToStaticMarkup(await page(['download', 'app']))).toContain('Synthetic brand download');
    expect(requireLocale).toHaveBeenCalledWith('en');
    await expect(page(['download', 'app'], 'unsupported')).rejects.toThrow('Unsupported locale');
  });

  it.each([['download', 'app'], ['help']])('does not expose brand pages on Default: %s', async (...parts) => {
    selection.current = { id: 'default' };
    await expect(page(parts)).rejects.toThrow('Not found');
    expect(requireLocale).not.toHaveBeenCalled();
  });

  it.each([['download/app'], ['download', 'missing'], ['checkout', 'campaign'], ['apps', 'synthetic']])(
    'does not reinterpret or fall through to %s', async (...parts) => {
      await expect(page(parts)).rejects.toThrow('Not found');
      expect(requireLocale).not.toHaveBeenCalled();
    },
  );

  it.each(['checkout/custom', 'account/profile', 'apps/partner', 'auth/finish', 'products/special', 'api/offer', '/download/app', 'download//app'])(
    'rejects unsafe or reserved registrations: %s', (path) => {
      expect(() => defineBrandPages([[path, render]])).toThrow('Invalid or duplicate brand page');
    },
  );

  it('rejects duplicate route registration', () => {
    expect(() => defineBrandPages([['download/app', render], ['download/app', render]])).toThrow('Invalid or duplicate brand page');
  });
});
