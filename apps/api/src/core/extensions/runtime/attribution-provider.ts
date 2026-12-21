import type { AttributionProviderPort } from '@/types/attribution-provider';
import { callContract } from './plugin-runtime';
import { snapshotAttributionProviders } from '../registry';
import type { AttributionV1Output, AttributionV1Method, AttributionV1Input } from '@jiffoo/shared';

export const attributionProviderAdapter: AttributionProviderPort = {
  snapshot: () => snapshotAttributionProviders(),
  async invoke<M extends AttributionV1Method>(slug: string, method: M, input: AttributionV1Input<M>) {
    return await callContract(slug, 'attribution', 1, method, input) as AttributionV1Output<M>;
  },
  async lock(tx, expected) {
    await tx.$queryRaw`SELECT i.id FROM public.plugin_installations i JOIN public.plugin_installs p ON p.slug = i."pluginSlug" WHERE i.id = ${expected.installationId} FOR SHARE OF i,p`;
    return (await snapshotAttributionProviders(tx)).some(row => row.installationId === expected.installationId && row.pluginSlug === expected.pluginSlug && row.generation === expected.generation);
  },
};
