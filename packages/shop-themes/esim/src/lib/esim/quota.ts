import type { EsimAsset } from '../api';
import { pickCopy, type ThemeCopy } from '../../site';

/** Whether an eSIM is in service, as the eSIM platform reports it. */
export type EsimQuotaState = 'NOT_ACTIVATED' | 'ACTIVE' | 'EXHAUSTED' | 'EXPIRED';

/** What is shown of one eSIM's quota. A figure is null when the platform gives none. */
export interface EsimQuota {
  totalMb: number | null;
  usedMb: number | null;
  /** Never below zero: the platform may report a little more used than the plan holds. */
  remainingMb: number | null;
  /** The share of the plan that is used, from 0 to 1; null without both figures or for an empty plan. */
  usedShare: number | null;
  /** When the plan in use runs out; null before the eSIM's first use. */
  expiresAt: string | null;
  state: EsimQuotaState | null;
}

const QUOTA_STATES: readonly EsimQuotaState[] = ['NOT_ACTIVATED', 'ACTIVE', 'EXHAUSTED', 'EXPIRED'];

function megabytes(value: unknown): number | null {
  // A blank is the platform saying nothing, not saying zero.
  if (typeof value === 'string' && !value.trim()) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const figure = Number(value);
  return Number.isFinite(figure) && figure >= 0 ? figure : null;
}

/** The quota of an eSIM, figure by figure, from what the platform reported of it. */
export function esimQuotaOf(asset: EsimAsset): EsimQuota {
  const totalMb = megabytes(asset.quotaTotalMb);
  const usedMb = megabytes(asset.quotaUsedMb);
  const both = totalMb !== null && usedMb !== null;
  const rawState = typeof asset.quotaState === 'string' ? asset.quotaState.trim().toUpperCase() : '';
  return {
    totalMb,
    usedMb,
    remainingMb: both ? Math.max(totalMb - usedMb, 0) : null,
    usedShare: both && totalMb > 0 ? Math.min(usedMb / totalMb, 1) : null,
    expiresAt: typeof asset.quotaExpiresAt === 'string' && asset.quotaExpiresAt.trim() ? asset.quotaExpiresAt : null,
    state: (QUOTA_STATES as readonly string[]).includes(rawState) ? (rawState as EsimQuotaState) : null,
  };
}

/** A quota figure for people: megabytes up to a gigabyte, gigabytes from there on. */
export function formatMb(megabytes: number): string {
  // `Number` drops the trailing zeros a fixed count of digits leaves ("1.50" → "1.5").
  const plain = (value: number, digits: number) => String(Number(value.toFixed(digits)));
  return megabytes < 1024 ? `${plain(megabytes, 1)} MB` : `${plain(megabytes / 1024, 2)} GB`;
}

/** The state of the plan on an eSIM in every storefront locale (never show the raw enum). */
const QUOTA_STATE: Record<EsimQuotaState, ThemeCopy> = {
  NOT_ACTIVATED: { en: 'Not activated', hans: '未激活', hant: '未啟用', ja: '未アクティブ', ko: '비활성', fr: 'Non activé', de: 'Nicht aktiviert' },
  ACTIVE: { en: 'In use', hans: '使用中', hant: '使用中', ja: '使用中', ko: '사용 중', fr: 'En service', de: 'Aktiv' },
  EXHAUSTED: { en: 'Used up', hans: '已用完', hant: '已用完', ja: '使い切り', ko: '소진됨', fr: 'Épuisé', de: 'Aufgebraucht' },
  EXPIRED: { en: 'Expired', hans: '已过期', hant: '已過期', ja: '有効期限切れ', ko: '만료됨', fr: 'Expiré', de: 'Abgelaufen' },
};

export function quotaStateLabel(state: EsimQuotaState, locale: string | undefined): string {
  return pickCopy(locale, QUOTA_STATE[state]);
}
