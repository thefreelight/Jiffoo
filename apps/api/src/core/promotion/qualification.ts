import type { PromotionV1Input } from '@jiffoo/shared';
import { ApiError } from '@/utils/api-errors';

type Qualification = (pluginSlug: string, request: PromotionV1Input) => Promise<unknown>;
let qualify: Qualification | undefined;

export function registerPromotionQualification(adapter: Qualification) {
  qualify = adapter;
}

export function qualifyPromotion(pluginSlug: string, request: PromotionV1Input): Promise<unknown> {
  if (!qualify) throw new ApiError('CONTRACT_CALL_FAILED');
  return qualify(pluginSlug, request);
}
