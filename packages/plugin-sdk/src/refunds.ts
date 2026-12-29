import type { PluginContext } from '../../shared/src/extensions/plugin-contract';
import { refundV1Methods, type RefundAdapterV1 } from '../../shared/src/extensions/contracts/refund-v1';

/** Register the optional, capture-scoped provider refund capability. */
export function registerRefundAdapter(context: Pick<PluginContext, 'contracts'>, adapter: RefundAdapterV1): void {
  context.contracts.implement('refund', 1, {
    describe: input => adapter.describe(refundV1Methods.describe.input.parse(input)),
    request: input => adapter.request(refundV1Methods.request.input.parse(input)),
    queryByRequestKey: input => adapter.queryByRequestKey(refundV1Methods.queryByRequestKey.input.parse(input)),
    ...(adapter.handleWebhook ? { handleWebhook: (input: unknown) => adapter.handleWebhook!(refundV1Methods.handleWebhook.input.parse(input)) } : {}),
  });
}

export type { ObservedRefundFact, RefundAdapterV1, RefundProviderFact, RefundProviderRequest } from '../../shared/src/extensions/contracts/refund-v1';
