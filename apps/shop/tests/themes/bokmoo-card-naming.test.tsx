import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cardName, cardDescription, catalogCardDescription, knownCardOf } from '@shop-themes/bokmoo/src/lib/card-copy';

const __filename = fileURLToPath(import.meta.url);
const srcDir = path.resolve(__dirname, '../../../../packages/shop-themes/bokmoo/src');

/**
 * The card with the Bluetooth inside is sold as the "Smart eSIM Card" (renamed 2026-11-30 — "Bluetooth card"
 * named the part, not the product). Its name never says Bluetooth in any storefront language; the facts
 * about Bluetooth stay in the description and the spec table, where they are facts and not a name.
 */
describe('the Smart eSIM Card is not called "Bluetooth card"', () => {
  const product = { id: 'odoo-product-7', slug: 'bokmoo-ble-v1' };

  it.each(['en', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'fr', 'de'])('names it without Bluetooth in %s', (locale) => {
    const name = cardName(product, locale);
    expect(name).toBeTruthy();
    expect(name).not.toMatch(/bluetooth|蓝牙|藍牙|ブルートゥース|블루투스/i);
  });

  it('still says Bluetooth where it is a fact: the description the catalog carries', () => {
    expect(catalogCardDescription(product)).toMatch(/over Bluetooth/);
  });

  it('keeps its translation under both the catalog\u2019s current text and its renamed text', () => {
    const card = knownCardOf(product)!;
    expect(card.sourceDescriptions).toHaveLength(2);
    for (const source of card.sourceDescriptions) {
      expect(cardDescription({ ...product, description: source }, 'zh-Hans')).toMatch(/^Bokmoo 智能 eSIM 卡/);
    }
    // and a description the store owner rewrites is shown as written
    expect(cardDescription({ ...product, description: 'Rewritten by the store.' }, 'zh-Hans')).toBeNull();
  });

  it('no page copy in the theme names the card "Bluetooth card" (facts about Bluetooth are fine)', () => {
    const files = ['components/HomeStage.tsx', 'components/HardwareSection.tsx', 'components/PhoneCardPage.tsx', 'components/ProductDetailPage.tsx', 'lib/card-copy.ts'];
    // a string literal that is the NAME: optional brand, then "Bluetooth card" / 蓝牙卡(片) / 藍牙卡(片) / Bluetoothカード / 블루투스 카드 / carte Bluetooth / Bluetooth-Karte
    const nameLiteral = /'[^'\n]*(Bokmoo Bluetooth [Cc]ard|Bokmoo 蓝牙卡|Bokmoo 藍牙卡|Bokmoo Bluetoothカード|Bokmoo 블루투스 카드|Carte Bokmoo Bluetooth|Bokmoo Bluetooth-Karte|^Bluetooth card$|'Bluetooth card'|'蓝牙卡片'|'藍牙卡片'|'블루투스 카드'|'Carte Bluetooth'|'Bluetooth-Karte')/;
    for (const file of files) {
      const source = readFileSync(path.join(srcDir, file), 'utf8');
      // comments and the catalog fixtures kept in card-copy (the text the catalog carries) are not page copy
      // In card-copy the two lines under `sourceDescriptions` are the catalog's own English text, kept only to
      // recognise it (it is matched against, never shown); everything else is page copy.
      const pageCopy = source
        .split('\n')
        .filter((line) => !/^\s*(\/\/|\*|\/\*\*)/.test(line))
        .join('\n')
        .replace(/sourceDescriptions: \[[\s\S]*?\n    \],/, '')
      // ...and the English description is the catalog's own text too (it follows the catalog, and changes when
      // the catalog is renamed) — only the NAME, which is the site's, must not say Bluetooth in any language.
      .replace(/en: 'Bokmoo (Bluetooth|Smart eSIM) Card — manage multiple eSIM profiles wirelessly[^'\n]*'/, '');

      expect(pageCopy, file).not.toMatch(nameLiteral);
    }
  });
});
