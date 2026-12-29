export type RefundCapture = {
  captureId: string; paymentId: string; currency: string; refundRequired: boolean;
  capturedAmount: string; refundedAmount: string; pendingRefundAmount: string; remainingRefundableAmount: string;
  canRequestProviderRefund?: boolean;
  refunds: Array<{ id: string; amount: string; currency: string; reference: string | null; status: 'PENDING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
    providerRequestId?: string | null; providerRequestStatus?: RefundRequest['status'] | null }>;
};
export type RefundRequest = { id: string; refundId: string; status: 'QUEUED' | 'SUBMITTING' | 'PENDING' | 'UNKNOWN' | 'SUCCEEDED' | 'FAILED' | 'CANCELLED' };

function places(currency: string) {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 0;
}
export function decimalRefund(value: string, currency: string) {
  const decimals = places(currency);
  const padded = value.padStart(decimals + 1, '0');
  return decimals ? padded.slice(0, -decimals) + '.' + padded.slice(-decimals) : padded;
}
export function minorRefund(value: string, currency: string) {
  const decimals = places(currency);
  if (!/^\d+(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  if (fraction.length > decimals) return null;
  return (whole + fraction.padEnd(decimals, '0')).replace(/^0+/, '') || null;
}
