'use client';

import { useT } from 'shared/src/i18n/react';
import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { availableCoreOrderActions, submitCoreOrderAction, type CoreAdminOrder, type CoreOrderAction } from '@/lib/core-order-actions';

const labels = {
  ship: ['Ship order', 'Enter the carrier and tracking number for this shipment.'],
  deliver: ['Mark delivered', 'Confirm that the shipment has been delivered.'],
  record: ['Record manual payment', 'Enter the reference for the payment already received outside Jiffoo.'],
  cancel: ['Cancel order', 'Enter a reason for cancelling this order.'],
  refund: ['Record offline refund', 'Only record a full refund already completed outside Jiffoo. This does not send money.'],
  'review-paid': ['Confirm payment received', 'Enter the reference confirming that the provider collected this payment.'],
  'review-not-charged': ['Close as not charged', 'Enter the reference confirming that the provider did not collect this payment.'],
  'required-refund': ['Record required offline refund', 'Enter the reference for the refund already completed for this provider payment.'],
} as const;

export function CoreOrderActions({ order, onSaved }: { order: CoreAdminOrder; onSaved: () => void }) {
  const t = useT();
  const [action, setAction] = useState<CoreOrderAction>();
  const [reference, setReference] = useState('');
  const [tracking, setTracking] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const idempotencyKey = useRef('');
  const actions = availableCoreOrderActions(order);
  if (!actions.length && !action) return null;

  function open(value: CoreOrderAction) {
    idempotencyKey.current = '';
    setReference('');
    setTracking('');
    setError('');
    setAction(value);
  }

  async function submit() {
    if (!action || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      if (action.kind === 'refund' || action.kind === 'required-refund') idempotencyKey.current ||= crypto.randomUUID();
      const result = await submitCoreOrderAction(order, action, { reference, tracking, idempotencyKey: idempotencyKey.current });
      if (!result.success) throw new Error(result.error?.message || 'The Core rejected this operation.');
      setAction(undefined);
      onSaved();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('merchant.orders.orderFailed'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const inputLabel = action?.kind === 'ship' ? 'Carrier' : action?.kind === 'cancel' ? 'Cancellation reason' : 'Reference';
  return (
    <section aria-label={t('merchant.orders.orderActions')} className="flex flex-wrap gap-2">
      {actions.map(value => {
        const identity = 'paymentId' in value ? value.paymentId : '';
        const suffix = 'providerPaymentId' in value ? value.providerPaymentId : identity;
        return <Button key={`${value.kind}:${suffix}`} type="button" variant="outline" onClick={() => open(value)}>
          {labels[value.kind][0]}{suffix ? ` · ${suffix}` : ''}
        </Button>;
      })}
      <Dialog open={Boolean(action)} onOpenChange={visible => { if (!visible && !inFlight.current) setAction(undefined); }}>
        {action && <DialogContent>
          <DialogHeader>
            <DialogTitle>{labels[action.kind][0]}</DialogTitle>
            <DialogDescription>{labels[action.kind][1]}</DialogDescription>
          </DialogHeader>
          {action.kind !== 'deliver' && <div className="space-y-2">
            <Label htmlFor="core-order-reference">{inputLabel}</Label>
            <Input id="core-order-reference" maxLength={256} value={reference} disabled={busy}
              onChange={event => setReference(event.target.value)} />
          </div>}
          {action.kind === 'ship' && <div className="space-y-2">
            <Label htmlFor="core-order-tracking">{t('merchant.orders.trackingField')}</Label>
            <Input id="core-order-tracking" value={tracking} disabled={busy}
              onChange={event => setTracking(event.target.value)} />
          </div>}
          {error && <p role="alert">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setAction(undefined)}>{t('merchant.orders.goBack')}</Button>
            <Button type="button" disabled={busy || action.kind !== 'deliver' && !reference.trim() || action.kind === 'ship' && !tracking.trim()}
              onClick={() => void submit()}>{labels[action.kind][0]}</Button>
          </DialogFooter>
        </DialogContent>}
      </Dialog>
    </section>
  );
}
