import { callContract } from '@/core/extensions/runtime/plugin-runtime';
import { PLUGIN_CONTRACT_VERSIONS, type TaxV1Input } from '@jiffoo/shared';

declare const input: TaxV1Input<'calculate'>;

async function typecheckOnly() {
  const result = await callContract('tax-plugin', 'tax', PLUGIN_CONTRACT_VERSIONS.tax, 'calculate', input);
  const amount: number = result.totalTaxMinor;
  void amount;
  // @ts-expect-error A Tax result does not have payment fields.
  void result.unpaidTimeoutMinutes;
  // @ts-expect-error A payment method cannot be dispatched on Tax.
  await callContract('tax-plugin', 'tax', 1, 'describe', input);
  // @ts-expect-error The Tax version comes from the capability catalogue.
  await callContract('tax-plugin', 'tax', 2, 'calculate', input);
  // @ts-expect-error Money is represented in integer minor units, not text.
  await callContract('tax-plugin', 'tax', 1, 'calculate', { ...input, shippingAmountMinor: '12.50' });
  // @ts-expect-error An ordinary Tax request requires a jurisdiction.
  await callContract('tax-plugin', 'tax', 1, 'calculate', { currency: 'USD', lines: [], shippingAmountMinor: 0 });
}
void typecheckOnly;
