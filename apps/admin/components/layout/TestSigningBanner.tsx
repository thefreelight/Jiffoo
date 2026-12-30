'use client';

import { useT } from 'shared/src/i18n/react';
import { useMarketplaceStatus } from '@/lib/marketplace';
import { adminOperationsColumn } from './page-layout';

export function TestSigningBanner({ framed = false }: { framed?: boolean }) {
  const t = useT();
  const { data } = useMarketplaceStatus();
  if (!data?.testSigningMode) return null;
  const banner = <div role="alert" aria-label={t('merchant.plugins.marketplace.testSigningMode')} className="mb-6 rounded-lg border border-attention-line bg-attention-soft px-4 py-3 text-attention">
    <strong>{t('merchant.plugins.marketplace.testSigningMode')}</strong>
    <span className="ml-3">{t('merchant.plugins.marketplace.testSigningWarning')}</span>
  </div>;
  return framed ? <div data-admin-framed-banner className={`${adminOperationsColumn} pt-16 min-[769px]:pt-10`}>{banner}</div> : banner;
}
