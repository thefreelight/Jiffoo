'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { PurchaseOutcome, QuoteConfirmation } from '@/lib/purchase-confirmation';

type Copy = Record<'title' | 'expires' | 'expired' | 'confirm' | 'changed' | 'retry' | 'unknown' | 'existing' | 'refresh', string>;

type ReviewProps = {
  quote: QuoteConfirmation;
  summary: ReactNode;
  confirm(): Promise<PurchaseOutcome>;
  onOrder(orderId: string, recovered?: boolean): void;
  onRefresh(): void;
  onEdit?(): void;
  existingOrder?: ReactNode;
  copy: Copy;
};

export function QuotedPurchaseReview(props: ReviewProps) {
  return <QuoteAttempt key={props.quote.quoteId + ':' + props.quote.confirmationDigest} {...props} />;
}

function QuoteAttempt({ quote, summary, confirm, onOrder, onRefresh, onEdit, existingOrder, copy }: ReviewProps) {
  const [status, setStatus] = useState<'ready' | 'busy' | 'changed' | 'unknown' | 'existing'>('ready');
  const expiresAt = Date.parse(quote.expiresAt);
  const [expired, setExpired] = useState(() => !Number.isFinite(expiresAt) || Date.now() >= expiresAt);
  useEffect(() => {
    const delay = expiresAt - Date.now();
    if (!Number.isFinite(delay) || delay <= 0) return;
    const timer = setTimeout(() => setExpired(true), delay);
    return () => clearTimeout(timer);
  }, [expiresAt]);

  async function submit() {
    if (status !== 'unknown' && (status !== 'ready' || expired)) return;
    setStatus('busy');
    const result = await confirm().catch(() => ({ kind: 'unknown' } as const));
    if (result.kind === 'ordered') onOrder(result.orderId, result.recovered);
    else if (result.kind === 'requote') setStatus('changed');
    else if (result.kind === 'check-existing') setStatus('existing');
    else setStatus('unknown');
  }

  return <section aria-label={copy.title} className="space-y-3">
    {summary}
    {Number.isFinite(expiresAt) && <p>{copy.expires} <time dateTime={quote.expiresAt}>{new Date(expiresAt).toLocaleString()}</time></p>}
    {status === 'unknown' && <p role="alert">{copy.unknown}</p>}
    {status === 'existing' && <><p role="alert">{copy.existing}</p>{existingOrder}</>}
    {status === 'changed' && <p role="alert">{copy.changed}</p>}
    {status === 'ready' && expired && <p role="status">{copy.expired}</p>}
    {status === 'changed' || (status === 'ready' && expired)
      ? <button type="button" onClick={onRefresh}>{copy.refresh}</button>
      : status !== 'existing' && <button type="button" onClick={() => void submit()} disabled={status === 'busy'}>{status === 'unknown' ? copy.retry : copy.confirm}</button>}
    {onEdit && status === 'ready' && !expired && <button type="button" onClick={onEdit}>{copy.refresh}</button>}
  </section>;
}
