import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { localizeExtensionDescription, localizeExtensionName } from '@/lib/extension-catalog-zh';

/**
 * The catalog carries an English name and description for a plugin and nothing else, so a Chinese
 * administrator reads an English sidebar unless the admin has a Chinese entry for the slug. These
 * checks keep the two tables whole:
 *
 *  - the two tables name the same slugs;
 *  - an entry has a name and a description in both;
 *  - the two functions answer the entry, and leave other languages alone.
 *
 * Which plugins must have an entry is not decided here: a plugin that is not free does not belong
 * in this repository at all, so the release check of the repository that publishes the plugins is
 * the one that refuses a plugin without a Chinese name.
 */

const ADMIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SOURCE = path.join(ADMIN, 'lib', 'extension-catalog-zh.ts');

/** The slugs a table names, read from the source the way it is written. */
function slugsOf(table: 'ZH_HANS' | 'ZH_HANT'): string[] {
  const text = fs.readFileSync(SOURCE, 'utf8');
  const start = text.indexOf(`const ${table}: Record<string, ExtensionCatalogLocalization> = {`);
  if (start < 0) throw new Error(`${table} was not found in ${SOURCE}`);
  const body = text.slice(start, text.indexOf('\n};', start));
  return [...body.matchAll(/^ {2}(?:'([^']+)'|([a-z][a-z0-9]*)):[ \n]/gm)].map((match) => match[1] ?? match[2]);
}

describe('extension catalog Chinese overlays', () => {
  const hans = slugsOf('ZH_HANS');
  const hant = slugsOf('ZH_HANT');

  it('names the same slugs in both tables', () => {
    expect(hans.length).toBeGreaterThan(0);
    expect([...hans].sort()).toEqual([...hant].sort());
  });

  it('names no slug twice', () => {
    expect(new Set(hans).size).toBe(hans.length);
  });

  it('has a name and a description for each slug in both languages', () => {
    for (const slug of hans) {
      for (const locale of ['zh-Hans', 'zh-Hant'] as const) {
        const name = localizeExtensionName(slug, 'fallback', locale);
        const description = localizeExtensionDescription(slug, 'fallback', locale);
        expect(name, `${slug} ${locale} name`).not.toBe('fallback');
        expect(name.trim(), `${slug} ${locale} name`).not.toBe('');
        expect(description, `${slug} ${locale} description`).not.toBe('fallback');
        expect(description.trim(), `${slug} ${locale} description`).not.toBe('');
      }
    }
  });

  it('answers only Chinese, and falls back for a slug it does not know', () => {
    expect(localizeExtensionName('seo', 'fallback', 'en')).toBe('fallback');
    expect(localizeExtensionDescription('seo', 'fallback', 'en')).toBe('fallback');
    expect(localizeExtensionName('not-a-plugin', 'fallback', 'zh-Hans')).toBe('fallback');
    expect(localizeExtensionDescription('not-a-plugin', 'fallback', 'zh-Hant')).toBe('fallback');
  });
});
