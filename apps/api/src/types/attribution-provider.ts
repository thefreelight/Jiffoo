import type { prisma } from '@/config/database';
import type { AttributionV1Input, AttributionV1Method, AttributionV1Output } from '@jiffoo/shared';

export type AttributionProviderSnapshot = Readonly<{ installationId: string; pluginSlug: string; generation: string }>;
export type AttributionTransaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
/** Assembly-only port. Attribution owns signed facts, extensions owns provider lifecycle. */
export interface AttributionProviderPort {
  snapshot(): Promise<AttributionProviderSnapshot[]>;
  invoke<M extends AttributionV1Method>(slug: string, method: M, input: AttributionV1Input<M>): Promise<AttributionV1Output<M>>;
  lock(tx: AttributionTransaction, expected: AttributionProviderSnapshot): Promise<boolean>;
}
