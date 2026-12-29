export type { CommerceAddress, PricedLine } from './tax-request';

export type OrderPricing = {
  paymentAccount?: PaymentAccountIdentity;
  paymentAccounts: Array<{ method: string; account: PaymentAccountIdentity }>;
  shipping: { id: string; providerSlug: string; label: string; amountMinor: number } | null;
  unpaidTimeoutMinutes: number;
  tax: {
    pricesIncludeTax: boolean;
    totalTaxMinor: number;
    shippingTaxMinor?: number;
    lines: Array<{ lineId: string; taxMinor: number }>;
  };
};
import type { PaymentAccountIdentity } from '@jiffoo/shared';

