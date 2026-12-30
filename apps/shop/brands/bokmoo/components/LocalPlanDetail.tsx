'use client';

import { useEffect, useState } from 'react';
import { availabilityFetch } from '@/lib/client-availability';
import type { ShopLocale } from '@/lib/locale';
import type { PlanFacts as Facts } from '../lib/plans';
import { pickCopy } from '../site';
import { PlanFacts } from './PlanFacts';

export function LocalPlanDetail({ locale, slug }: { locale: ShopLocale; slug: string }) {
  const path = `/bff/bokmoo/plans/${encodeURIComponent(slug)}?locale=${encodeURIComponent(locale)}`;
  const [loaded, setLoaded] = useState<{ path: string; facts?: Facts }>();
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await availabilityFetch(path, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) return;
        const { data } = await response.json() as { data?: Facts };
        if (!controller.signal.aborted) setLoaded({ path, facts: data });
      } catch {
        // Supplemental plan facts must not interrupt the Core detail and purchase controls.
      }
    }
    void load();
    return () => controller.abort();
  }, [path]);
  const facts = loaded?.path === path ? loaded.facts : undefined;
  if (!facts) return null;
  return <section className="bm-hardware-facts" aria-labelledby="bokmoo-plan-facts">
    <div>
      <h2 id="bokmoo-plan-facts">{pickCopy(locale, { en: 'Travel plan details', hans: '旅行套餐详情', hant: '旅行套餐詳情' })}</h2>
      <PlanFacts locale={locale} facts={facts} />
    </div>
  </section>;
}
