export type QuoteConfirmation = Readonly<{ quoteId: string; confirmationDigest: string; expiresAt: string }>;

export type PurchaseOutcome =
  | { kind: 'ordered'; orderId: string; recovered?: true }
  | { kind: 'requote'; reason: 'QUOTE_EXPIRED' | 'QUOTE_CHANGED' | 'OUT_OF_STOCK' }
  | { kind: 'check-existing' }
  | { kind: 'unknown' };

type ConfirmPurchase = (body: Pick<QuoteConfirmation, 'quoteId' | 'confirmationDigest'>, idempotencyKey: string) => Promise<Response>;

export function purchaseConfirmation(quote: QuoteConfirmation, confirm: ConfirmPurchase, createKey: () => string, now = Date.now) {
  const expiresAt = Date.parse(quote.expiresAt);
  const body = Object.freeze({ quoteId: quote.quoteId, confirmationDigest: quote.confirmationDigest });
  let key: string | undefined;
  let pending: Promise<PurchaseOutcome> | undefined;
  let settled: PurchaseOutcome | undefined;

  const submit = async (): Promise<PurchaseOutcome> => {
    try {
      const response = await confirm(body, key!);
      const result: unknown = await response.json();
      if (!result || typeof result !== 'object') return { kind: 'unknown' };
      if ((response.status === 200 || response.status === 201) && 'success' in result && result.success === true && 'data' in result) {
        const data = result.data as { replayed?: boolean; order?: { id?: unknown } } | null;
        if (typeof data?.order?.id === 'string' && data.order.id) return {
          kind: 'ordered', orderId: data.order.id, ...(response.status === 200 || data.replayed ? { recovered: true } : {}),
        };
        return { kind: 'unknown' };
      }
      const code = 'error' in result && result.error && typeof result.error === 'object' && 'code' in result.error ? result.error.code : undefined;
      if ((response.status === 410 && code === 'QUOTE_EXPIRED') ||
        (response.status === 409 && (code === 'QUOTE_CHANGED' || code === 'OUT_OF_STOCK'))) return { kind: 'requote', reason: code };
      if (response.status === 409 && (code === 'IDEMPOTENCY_CONFLICT' || code === 'QUOTE_CONSUMED')) return { kind: 'check-existing' };
      return { kind: 'unknown' };
    } catch {
      return { kind: 'unknown' };
    }
  };

  return () => {
    if (settled) return Promise.resolve(settled);
    if (pending) return pending;
    // Once sent, an expired quote may still replay a purchase already committed by Core.
    if (!key && (!Number.isFinite(expiresAt) || now() >= expiresAt)) {
      return Promise.resolve(settled = { kind: 'requote', reason: 'QUOTE_EXPIRED' });
    }
    key ??= createKey();
    pending = submit().then(outcome => {
      if (outcome.kind !== 'unknown') settled = outcome;
      return outcome;
    }).finally(() => { pending = undefined; });
    return pending;
  };
}
