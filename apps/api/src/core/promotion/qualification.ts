import type { PromotionV1Input, promotionV1Methods } from '@jiffoo/shared';
import type { z } from 'zod';
import { ApiError } from '@/utils/api-errors';

type Qualification = (pluginSlug: string, request: PromotionV1Input) => Promise<unknown>;
type ScopedQualification = (slug: string, input: z.input<typeof promotionV1Methods.qualifyScoped.input>) => Promise<unknown>;
let qualify: Qualification | undefined;
let qualifyScoped: ScopedQualification | undefined;

export function registerPromotionQualification(adapter: Qualification, scoped?: ScopedQualification) {
  qualify = adapter;
  qualifyScoped = scoped;
}

export function qualifyScopedPromotion(slug: string, input: Parameters<ScopedQualification>[1]) {
  if (!qualifyScoped) throw new ApiError('CONTRACT_CALL_FAILED');
  return qualifyScoped(slug, input);
}

export function qualifyPromotion(pluginSlug: string, request: PromotionV1Input): Promise<unknown> {
  if (!qualify) throw new ApiError('CONTRACT_CALL_FAILED');
  return qualify(pluginSlug, request);
}
