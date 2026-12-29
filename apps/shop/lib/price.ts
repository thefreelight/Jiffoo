import type { ShopLocale } from './locale';

export function formatPrice(value: string | number, locale: ShopLocale, currency: string) {
  const formatter = new Intl.NumberFormat(locale, { style: 'currency', currency });
  return (formatter.format as (amount: string | number) => string)(value);
}

export function formatMinor(value: string, locale: ShopLocale, currency: string) {
  const places = new Intl.NumberFormat(locale, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 0;
  const absolute = value.replace(/^-/, '').padStart(places + 1, '0');
  const decimal = places ? absolute.slice(0, -places) + '.' + absolute.slice(-places) : absolute;
  return formatPrice((value.startsWith('-') ? '-' : '') + decimal, locale, currency);
}
