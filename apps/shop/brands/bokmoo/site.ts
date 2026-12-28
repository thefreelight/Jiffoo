export const supportEmail = 'support@bokmoo.com';

export function pickCopy(
  locale: string | undefined,
  copy: { en: string; hans?: string; hant?: string; ja?: string; ko?: string; fr?: string; de?: string },
): string {
  if (locale === 'zh-Hant') return copy.hant ?? copy.en;
  if (locale === 'zh-Hans') return copy.hans ?? copy.hant ?? copy.en;
  if (locale === 'ja' || locale === 'ko' || locale === 'fr' || locale === 'de') return copy[locale] ?? copy.en;
  return copy.en;
}
