import { countryCodes } from './countries';
import type { ShopLocale } from './locale';

const countrySet = new Set(countryCodes);

const copy = {
  en: { coverage: 'Coverage', allowance: 'Data', validity: 'Validity', days: (n: number) => `${n} ${n === 1 ? 'day' : 'days'}` },
  'zh-Hans': { coverage: '覆盖地区', allowance: '流量', validity: '有效期', days: (n: number) => `${n} 天` },
  'zh-Hant': { coverage: '覆蓋地區', allowance: '流量', validity: '有效期', days: (n: number) => `${n} 天` },
} as const;

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

/** Show only recognized storefront facts; variant attributes also carry internal metadata. */
export function variantLabel(name: string | undefined, attributes: unknown, locale: ShopLocale) {
  const esim = record(record(attributes)?.esim);
  const gb = record(esim?.data)?.gb;
  const days = esim?.validityDays;
  const destinations = esim?.destinations;
  if (!Array.isArray(destinations) || destinations.length === 0 || destinations.length > countryCodes.length
    || !destinations.every((code): code is string => typeof code === 'string' && countrySet.has(code))
    || typeof gb !== 'number' || !Number.isFinite(gb) || gb <= 0
    || typeof days !== 'number' || !Number.isSafeInteger(days) || days <= 0) return name;

  const labels = copy[locale];
  const coverage = [...new Set(destinations)].join(', ');
  return `${labels.coverage}: ${coverage} · ${labels.allowance}: ${gb} GB · ${labels.validity}: ${labels.days(days)}`;
}

export function variantOptionLabel(name: string, attributes: unknown, locale: ShopLocale) {
  const fields = record(attributes);
  if (fields && 'esim' in fields) return variantLabel(name, fields, locale);

  const options = Object.entries(fields ?? {})
    .filter(([key, value]) => /^(size|colou?r)$/i.test(key)
      && ((typeof value === 'string' && value.trim().length > 0)
        || (typeof value === 'number' && Number.isFinite(value))))
    .map(([key, value]) => `${key}: ${value}`);
  return options.length ? options.join(' / ') : name;
}
