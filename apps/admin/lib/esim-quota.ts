import type { CustomerEsim, EsimQuotaState } from './api';

/** What is shown of one eSIM's quota. A figure is null when the platform gives none. */
export interface EsimQuotaView {
  totalMb: number | null;
  usedMb: number | null;
  /** Never below zero: the platform may report a little more used than the plan holds. */
  remainingMb: number | null;
  /** The share of the plan that is used, from 0 to 1; null without both figures or an empty plan. */
  usedShare: number | null;
  expiresAt: string | null;
  state: EsimQuotaState | null;
}

const QUOTA_STATES: readonly EsimQuotaState[] = ['NOT_ACTIVATED', 'ACTIVE', 'EXHAUSTED', 'EXPIRED'];

function megabytes(value: unknown): number | null {
  // A blank is the platform saying nothing, not saying zero.
  if (typeof value === 'string' && !value.trim()) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const megabytes = Number(value);
  return Number.isFinite(megabytes) && megabytes >= 0 ? megabytes : null;
}

/** The quota of an eSIM, figure by figure, from what the platform reported of it. */
export function esimQuotaOf(esim: CustomerEsim): EsimQuotaView {
  const totalMb = megabytes(esim.quotaTotalMb);
  const usedMb = megabytes(esim.quotaUsedMb);
  const both = totalMb !== null && usedMb !== null;
  const rawState = typeof esim.quotaState === 'string' ? esim.quotaState.toUpperCase() : '';
  return {
    totalMb,
    usedMb,
    remainingMb: both ? Math.max(totalMb - usedMb, 0) : null,
    usedShare: both && totalMb > 0 ? Math.min(usedMb / totalMb, 1) : null,
    expiresAt: typeof esim.quotaExpiresAt === 'string' && esim.quotaExpiresAt.trim() ? esim.quotaExpiresAt : null,
    state: (QUOTA_STATES as readonly string[]).includes(rawState) ? (rawState as EsimQuotaState) : null,
  };
}

/** A quota figure for people: megabytes up to a gigabyte, gigabytes from there on. */
export function formatMb(megabytes: number): string {
  // `Number` drops the trailing zeros a fixed count of digits leaves ("1.50" → "1.5").
  const plain = (value: number, digits: number) => String(Number(value.toFixed(digits)));
  return megabytes < 1024 ? `${plain(megabytes, 1)} MB` : `${plain(megabytes / 1024, 2)} GB`;
}
