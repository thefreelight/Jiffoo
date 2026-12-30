import type { ShopLocale } from '@/lib/locale';
import { destinationName, type PlanFacts as Facts } from '../lib/plans';
import { pickCopy } from '../site';

export function PlanFacts({ facts, locale }: { facts: Facts; locale: ShopLocale }) {
  const number = new Intl.NumberFormat(locale);
  const names = new Intl.ListFormat(locale, { style: 'short' });
  return <dl className="my-3 grid gap-2 text-sm sm:grid-cols-2">
    <div>
      <dt className="text-subtle">{pickCopy(locale, { en: 'Data allowance', hans: '流量额度', hant: '流量額度' })}</dt>
      <dd>{number.format(facts.gb)} GB</dd>
    </div>
    <div>
      <dt className="text-subtle">{pickCopy(locale, { en: 'Validity', hans: '有效期', hant: '有效期' })}</dt>
      <dd>{new Intl.NumberFormat(locale, { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(facts.validityDays)}</dd>
    </div>
    <div className="sm:col-span-2">
      <dt className="text-subtle">{pickCopy(locale, { en: 'Coverage', hans: '覆盖地区', hant: '覆蓋地區' })}</dt>
      <dd>{names.format(facts.destinations.map(code => destinationName(code, locale)))}</dd>
    </div>
  </dl>;
}
