import type { Product } from '@/lib/catalog';
import type { ShopLocale } from '@/lib/locale';
import { pickCopy } from '../site';

export const catalogGroups = [1, 2, 3] as const;
export type CatalogGroup = typeof catalogGroups[number];
const groupCopy: Record<CatalogGroup, string> = {
  1: 'Travel eSIM data plan. Check coverage before choosing.',
  2: 'Travel eSIM data plan. Compare data allowances.',
  3: 'Travel eSIM data plan. Review plan validity.',
};
export function planSearchPhrase(group: CatalogGroup) {
  return groupCopy[group];
}
export const fixtureSlugPrefix = 'bokmoo-qa-';
const snapshotSha256 = '3831fec1e6cc6ade2e3a96d274c8b0674943201a2494d67f249538b271f81ebb';

export const planRegions = {
  EU: { en: 'Europe', hans: '欧洲', hant: '歐洲' },
  APAC: { en: 'Asia Pacific', hans: '亚太', hant: '亞太' },
  SEA: { en: 'Southeast Asia', hans: '东南亚', hant: '東南亞' },
  GLOBAL: { en: 'Global', hans: '全球', hant: '全球' },
  HKMO: { en: 'Hong Kong & Macao', hans: '中国港澳', hant: '港澳地區' },
  GC: { en: 'Greater China', hans: '大中华', hant: '大中華' },
  JK: { en: 'Japan & South Korea', hans: '日韩', hant: '日韓' },
  AU: { en: 'Australia & New Zealand', hans: '澳新', hant: '澳新' },
} as const;

type Region = keyof typeof planRegions;
export type PlanFacts = { destinations: string[]; gb: number; validityDays: number; region?: Region };
type Variant = NonNullable<Product['variants']>[number];
export type LocalPlan = { id: string; slug: string; name: string; price: number; facts: PlanFacts };

function object(input: unknown): Record<string, unknown> | undefined {
  return input && typeof input === 'object' && !Array.isArray(input)
    ? input as Record<string, unknown> : undefined;
}

function fixtureCatalogGroup(variant: Variant) {
  const provenance = object(variant.attributes?.bokmooCatalogQa);
  if (provenance?.sourceSnapshotSha256 !== snapshotSha256) return;
  return catalogGroups.find(group => group === provenance.catalogGroup);
}

export function planFacts(variant: Variant & { isActive?: boolean }): PlanFacts | undefined {
  if (variant.isActive === false || !fixtureCatalogGroup(variant)) return;
  const esim = object(variant.attributes?.esim);
  const data = object(esim?.data);
  const coverage = esim?.destinations;
  const gb = data?.gb;
  const validityDays = esim?.validityDays;
  if (!Array.isArray(coverage) || !coverage.length || !coverage.every((code): code is string =>
    typeof code === 'string' && /^[A-Z]{2}$/.test(code))
    || typeof gb !== 'number' || !Number.isFinite(gb) || gb <= 0
    || typeof validityDays !== 'number' || !Number.isSafeInteger(validityDays) || validityDays <= 0) return;
  const destinations: string[] = [...new Set(coverage)];
  const prefix = variant.skuCode?.split('-')[0] ?? '';
  const region = destinations.length > 1 && Object.hasOwn(planRegions, prefix) ? prefix as Region : undefined;
  return { destinations, gb, validityDays, region };
}

export function localPlans(products: Product[], group?: CatalogGroup): LocalPlan[] {
  return products.flatMap(({ id, slug, name, price, variants }) => {
    // The accepted catalog has one variant per SKU. Do not give a multi-variant product a single coverage claim.
    if (!slug.startsWith(fixtureSlugPrefix) || variants?.length !== 1) return [];
    const variant = variants[0];
    const facts = planFacts(variant);
    if (!facts) return [];
    if (group !== undefined && fixtureCatalogGroup(variant) !== group) {
      throw new Error('The Core plan has mismatched catalog group provenance');
    }
    return [{ id, slug, name, price, facts }];
  }).sort((a, b) => a.slug.localeCompare(b.slug, 'en'));
}

const aliases: Record<string, string[]> = {
  KR: ['Korea', 'South Korea', '韓國', '韩国'],
  US: ['USA', 'US', 'United States', '美国', '美國'],
  GB: ['UK', 'Britain', 'United Kingdom'],
  MO: ['Macau', 'Macao'],
  APAC: ['Asia-Pacific', 'Asia', '亞洲', '亚洲'],
  EU: ['European Union', 'Europe 30+'],
  HKMO: ['Hong Kong & Macau', 'Hong Kong and Macao'],
};

function normalize(text: string) {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
}

export function destinationName(code: string, locale: ShopLocale) {
  return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code;
}

export function filterLocalPlans(plans: LocalPlan[], query: string, destination: string, locale: ShopLocale) {
  const q = normalize(query);
  const selection = destination.toUpperCase();
  const names = new Intl.DisplayNames([locale], { type: 'region' });
  const english = new Intl.DisplayNames(['en'], { type: 'region' });
  const countries = new Set(plans.flatMap(plan => plan.facts.destinations));
  const matchingCountries = new Set([...countries].filter(code =>
    [code, names.of(code) ?? '', english.of(code) ?? '', ...(aliases[code] ?? [])].some(term => normalize(term) === q)));
  const matchingRegions = new Set((Object.keys(planRegions) as Region[]).filter(region =>
    [region, planRegions[region].en, pickCopy(locale, planRegions[region]), ...(aliases[region] ?? [])]
      .some(term => normalize(term) === q)));

  return plans.filter(plan => {
    const { region, destinations } = plan.facts;
    if (selection && region !== selection && !destinations.includes(selection)) return false;
    if (!q) return true;
    if (matchingCountries.size || matchingRegions.size) {
      return destinations.some(code => matchingCountries.has(code)) || (region !== undefined && matchingRegions.has(region));
    }
    return normalize(plan.name).includes(q) || normalize(plan.slug).includes(q) ||
      destinations.some(code => normalize(names.of(code) ?? '').includes(q) || normalize(english.of(code) ?? '').includes(q));
  });
}
