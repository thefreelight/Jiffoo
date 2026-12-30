// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { advancedOrderProjection, orderRefundCommand } from 'shared/src/advanced-orders';
import advancedFixtures from '../../../packages/shared/contracts/advanced-order.fixtures.json';
import { AdvancedOrderDetails } from '../components/orders/AdvancedOrderDetails';
import { AdvancedRefundForm } from '../components/orders/AdvancedRefundForm';
import { AdvancedFulfillmentActions } from '../components/orders/AdvancedFulfillmentActions';
import { AdvancedShipmentActions } from '../components/orders/AdvancedShipmentActions';
import { ExistingRefundRequest } from '../components/orders/ExistingRefundRequest';
import { OrderExecutionHistory } from '../components/orders/OrderExecutionHistory';
import { ordersApi } from '../lib/api';
import * as advancedApi from '../lib/advanced-order-api';
const { refundCommandBody } = advancedApi;

const fixture = advancedOrderProjection.parse({
  orderId: 'synthetic-order', currency: 'USD', evidence: 'UNIT_LEVEL',
  lines: [
    { orderItemId: 'synthetic-line', productId: 'digital', variantId: 'digital-sku', quantity: 1, counts: { UNKNOWN: 1 }, unitIds: ['synthetic-unit-digital'] },
    { orderItemId: 'synthetic-other-line', productId: 'physical', variantId: 'physical-sku', quantity: 1, counts: { DELIVERED: 1 }, unitIds: ['synthetic-unit-physical'] },
  ],
  shipments: [],
  paymentAttempts: [{ id: 'synthetic-attempt', method: 'Fixture payment', attemptNumber: 1, status: 'SUCCEEDED', expiresAt: null, eligibleForResume: false }],
  dimensions: {
    payment: { status: 'PAID', deadline: null, acceptedCaptureId: 'synthetic-capture', correctionCaptureIds: [] },
    fulfillment: { counts: { DELIVERED: 1, UNKNOWN: 1 }, total: 2 },
    logistics: { shipmentCount: 2, shippedUnits: 1, deliveredUnits: 1 },
    refund: { completedMinor: '100', reservedMinor: '50', refundableMinor: '1050', refundableShippingMinor: '200', refundableShippingTaxMinor: '25' },
    promotion: { discountMinor: '25', statuses: ['CONSUMED'], applications: [
      { id: 'order-promo', scope: 'ORDER', minor: '10' },
      { id: 'line-promo', scope: 'ORDER_ITEM', minor: '10' },
      { id: 'unit-promo', scope: 'FULFILLMENT_UNIT', minor: '5' },
    ].map(promotion => ({
      promotionId: promotion.id, status: 'CONSUMED', discountMinor: promotion.minor,
      source: { scope: promotion.scope, ownerKey: 'core', campaignRef: promotion.id, promotionVersion: '1', eligibilityRevision: 'fixture' },
      selectedUnits: [{ unitId: 'synthetic-unit-digital', orderItemId: 'synthetic-line', amountMinor: promotion.minor }],
    })) },
    commission: { status: 'NOT_CONFIGURED' },
  },
  units: [{
    unitId: 'synthetic-unit-digital', orderItemId: 'synthetic-line', ordinal: 1, grossMinor: '1000',
    discountMinor: '25', merchandiseNetMinor: '975', itemTaxMinor: '75', kind: 'DIGITAL', status: 'UNKNOWN',
    revision: 1, refundableMerchandiseMinor: '775', refundableItemTaxMinor: '75',
    eligibility: { start: false, retry: false, allocateShipment: false },
  }, {
    unitId: 'synthetic-unit-physical', orderItemId: 'synthetic-other-line', ordinal: 1, grossMinor: '200',
    discountMinor: '0', merchandiseNetMinor: '200', itemTaxMinor: '0', kind: 'PHYSICAL', status: 'DELIVERED',
    revision: 1, refundableMerchandiseMinor: '200', refundableItemTaxMinor: '0',
    eligibility: { start: false, retry: false, allocateShipment: false },
  }],
});

afterEach(() => vi.unstubAllGlobals());

it('discovers an existing refund request from Core and checks it without submitting a refund', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container), client = new QueryClient();
  const read = vi.spyOn(ordersApi, 'providerRefundRequest').mockResolvedValue({
    request: { id: 'core-request', refundId: 'core-refund', status: 'SUCCEEDED' },
  });
  const submit = vi.spyOn(ordersApi, 'requestProviderRefund');
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><ExistingRefundRequest orderId="order"
      requestId="core-request" initialStatus="UNKNOWN" amount="120" currency="USD" locale="en" onRead={vi.fn()} /></QueryClientProvider>));
    expect(container.textContent).toContain('1.20 USD · Unknown result');
    await act(async () => container.querySelector('button')!.click());
    expect(read).toHaveBeenCalledExactlyOnceWith('order', 'core-request');
    expect(submit).not.toHaveBeenCalled();
    await act(async () => vi.waitFor(() => expect(container.textContent).toContain('1.20 USD · Completed')));
  } finally {
    await act(async () => root.unmount());
    client.clear(); container.remove(); read.mockRestore(); submit.mockRestore();
  }
});

it('loads one unit history only on expansion and displays the recorded observation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container), client = new QueryClient();
  const stamp = '2026-12-29T10:00:00Z';
  const read = vi.spyOn(advancedApi, 'readExecutionHistory').mockResolvedValue({ unitId: 'unit', executions: [
    { id: 'execution', sequence: 2, owner: 'PROVIDER', status: 'UNKNOWN', createdAt: stamp, finalizedAt: null, observations: [
      { id: 'observation', disposition: 'APPLIED', outcome: 'UNKNOWN', receivedAt: stamp, observedAt: stamp, sourceRevision: '42' },
      { id: 'rejected-observation', disposition: 'REJECTED', outcome: null, receivedAt: stamp, observedAt: null, sourceRevision: null },
    ] },
  ] });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><OrderExecutionHistory orderId="order" unitId="unit" locale="en" /></QueryClientProvider>));
    expect(read).not.toHaveBeenCalled();
    await act(async () => { const details = container.querySelector('details')!; details.open = true; details.dispatchEvent(new Event('toggle')); });
    expect(read).toHaveBeenCalledExactlyOnceWith('order', 'unit', expect.any(AbortSignal));
    await act(async () => vi.waitFor(() => expect(container.textContent).toContain('Revision 42')));
    expect(container.textContent).toContain('UNKNOWN · APPLIED');
    expect(container.textContent).toContain('REJECTED · Received');
  } finally {
    await act(async () => root.unmount());
    client.clear(); container.remove(); read.mockRestore();
  }
});

it('keeps server unit progress, package progress, refund reservations and extension absence separate', () => {
  const html = renderToStaticMarkup(<AdvancedOrderDetails projection={fixture} locale="en" paymentLabel="Paid" showExecutionHistory={false}
    lines={[{ id: 'synthetic-line', skuCode: 'SYNTHETIC', productName: 'Synthetic Digital SKU', variantName: null }]} />);
  expect(html).toContain('Unknown result');
  expect(html).toContain('9.75 USD');
  expect(html).toContain('Units delivered 1');
  expect(html).toContain('Reserved 0.50 USD');
  expect(html).toContain('Not configured');
  expect(html).toContain('Order · order-promo · Consumed · 0.10 USD');
  expect(html).toContain('Order line · line-promo · Consumed · 0.10 USD');
  expect(html).toContain('Fulfillment unit · unit-promo · Consumed · 0.05 USD');
  expect(html).toContain('Synthetic Digital SKU · SYNTHETIC · Unit 1 · Discount 0.05 USD');
});

it('recovers the original provider request after leaving and reopening the order', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient();
  const submit = vi.fn().mockResolvedValue({ outcome: 'unknown', requestId: 'provider-request-1' });
  const recover = vi.fn().mockResolvedValue({ outcome: 'completed' });
  const form = <QueryClientProvider client={client}><AdvancedRefundForm projection={fixture} captureId="synthetic-capture"
    unitNames={{}} fullRemainingMinor="430" allowPartial={false} allowFull locale="en" port={{ submit, recover }} /></QueryClientProvider>;
  try {
    await act(async () => root.render(form));
    expect(container.textContent).toContain('Core confirmed remaining amount: 4.30 USD');
    expect(container.textContent).not.toContain('10.50 USD');
    await act(async () => container.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
    expect(submit).toHaveBeenCalledTimes(1);
    const [attempt] = submit.mock.calls[0];
    expect(attempt.command).toEqual({ mode: 'FULL', captureId: 'synthetic-capture', reason: undefined });
    await act(async () => root.render(null));
    await act(async () => root.render(form));
    expect(container.querySelector('form')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
    expect(recover).toHaveBeenCalledExactlyOnceWith(attempt, 'provider-request-1');
    expect(submit).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
  }
});

it('submits only explicit eligible item and shipping components during a partial refund', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const client = new QueryClient();
  const submit = vi.fn().mockResolvedValue({ outcome: 'pending' });
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><AdvancedRefundForm projection={fixture} captureId="synthetic-capture"
      unitNames={{}} fullRemainingMinor="140"
      allowPartial allowFull={false} locale="en" port={{ submit, recover: vi.fn() }} /></QueryClientProvider>));
    for (const [name, value] of [['net:synthetic-unit-digital', '1.20'], ['shippingTax', '0.25']]) {
      Array.from(container.querySelectorAll('input')).find(node => node.name === name)!.value = value;
    }
    await act(async () => container.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
    expect(submit).not.toHaveBeenCalled();
    Array.from(container.querySelectorAll('input')).find(node => node.name === 'shippingTax')!.value = '0.20';
    await act(async () => container.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
    expect(submit.mock.calls[0][0].command.allocations).toEqual([
      { kind: 'ITEM_MERCHANDISE', unitId: 'synthetic-unit-digital', orderItemId: 'synthetic-line', amountMinor: '120' },
      { kind: 'SHIPPING_TAX', amountMinor: '20' },
    ]);
    expect(container.querySelector('form')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
  }
});

it('records a manual payment’s offline FULL refund with a receipt and no provider operation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container), client = new QueryClient();
  const provider = { submit: vi.fn(), recover: vi.fn() };
  const offline = { submit: vi.fn().mockResolvedValue({ outcome: 'completed' }), recover: vi.fn() };
  const onChanged = vi.fn();
  const render = (fullRemainingMinor: string) => act(async () => root.render(<QueryClientProvider client={client}>
    <AdvancedRefundForm projection={fixture} captureId="synthetic-capture" unitNames={{}} fullRemainingMinor={fullRemainingMinor}
      allowPartial={false} allowFull={false} locale="en" port={provider} offlinePort={offline} onChanged={onChanged} />
  </QueryClientProvider>));
  try {
    await render('1050');
    expect(container.textContent).toContain('This does not move money.');
    expect(container.textContent).not.toContain('Provider-executed refund');
    const mode = container.querySelector<HTMLSelectElement>('select')!;
    const reference = container.querySelector<HTMLInputElement>('input[name="reference"]')!;
    const namespace = container.querySelector<HTMLInputElement>('input[name="referenceNamespace"]')!;
    const button = container.querySelector<HTMLButtonElement>('button[type=submit]')!;
    expect(button.textContent).toBe('Record offline refund');
    await act(async () => {
      mode.value = 'FULL';
      mode.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(container.textContent).toContain('Core confirmed remaining amount: 10.50 USD');
    reference.value = '   ';
    namespace.value = 'settlement-check';
    await act(async () => button.click());
    expect(offline.submit).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Enter a refund reference');
    reference.value = ' receipt-42 ';
    namespace.value = ' invalid/namespace ';
    await act(async () => button.click());
    expect(offline.submit).not.toHaveBeenCalled();
    namespace.value = ' settlement-check ';
    await act(async () => button.click());
    expect(offline.submit).toHaveBeenCalledExactlyOnceWith({
      key: expect.any(String),
      command: { mode: 'FULL', captureId: 'synthetic-capture', reason: undefined },
      offline: { reference: 'receipt-42', referenceNamespace: 'settlement-check' },
    });
    expect(provider.submit).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalledTimes(1);
    await render('0');
    expect(container.textContent).toContain('Offline refund recorded.');
    expect(container.querySelector('form')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
  }
});

it('keeps provider actions blocked while reconciling an unknown offline PARTIAL refund', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container), client = new QueryClient();
  const provider = { submit: vi.fn(), recover: vi.fn() };
  const offline = { submit: vi.fn().mockRejectedValue(new Error('Synthetic lost response')), recover: vi.fn().mockResolvedValue({ outcome: 'completed' }) };
  const form = <QueryClientProvider client={client}><AdvancedRefundForm projection={fixture} captureId="synthetic-capture"
    unitNames={{}} fullRemainingMinor="140" allowPartial allowFull locale="en" port={provider} offlinePort={offline} /></QueryClientProvider>;
  try {
    await act(async () => root.render(form));
    expect(container.textContent).toContain('The payment provider executes this refund.');
    const method = container.querySelector<HTMLSelectElement>('select')!;
    await act(async () => {
      method.value = 'offline';
      method.dispatchEvent(new Event('change', { bubbles: true }));
    });
    for (const [name, value] of [['reference', 'receipt-43'], ['referenceNamespace', 'settlement-check'], ['net:synthetic-unit-digital', '1.20'], ['shippingTax', '0.20']]) {
      container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!.value = value;
    }
    await act(async () => container.querySelector<HTMLButtonElement>('button[type=submit]')!.click());
    const [attempt] = offline.submit.mock.calls[0];
    expect(attempt.command).toMatchObject({
      mode: 'PARTIAL',
      allocations: [
        { kind: 'ITEM_MERCHANDISE', unitId: 'synthetic-unit-digital', orderItemId: 'synthetic-line', amountMinor: '120' },
        { kind: 'SHIPPING_TAX', amountMinor: '20' },
      ],
    });
    expect(attempt.offline).toEqual({ reference: 'receipt-43', referenceNamespace: 'settlement-check' });
    await act(async () => root.render(null));
    await act(async () => root.render(form));
    expect(container.querySelector('form')).toBeNull();
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
    expect(offline.recover).toHaveBeenCalledExactlyOnceWith(attempt, undefined);
    expect(offline.submit).toHaveBeenCalledTimes(1);
    expect(provider.submit).not.toHaveBeenCalled();
    expect(provider.recover).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
  }
});

it('adapts the shared refund command to the published HTTP body without inventing a FULL amount', () => {
  const { partialRefund, fullRefund } = advancedFixtures;
  const partialCommand = orderRefundCommand.parse({
    mode: partialRefund.mode, captureId: partialRefund.captureId,
    allocations: partialRefund.allocations.map(({ amount, ...line }) => ({ ...line, amountMinor: amount })),
  });
  const fullCommand = orderRefundCommand.parse({ mode: fullRefund.mode, captureId: fullRefund.captureId });
  expect(refundCommandBody(partialCommand, partialRefund.currency)).toEqual(partialRefund);
  expect(refundCommandBody(fullCommand, fullRefund.currency)).toEqual(fullRefund);
  expect(refundCommandBody(fullCommand, fullRefund.currency)).not.toHaveProperty('amount');
});

it('refreshes shipping-only refund limits from the published balance fixture', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container), client = new QueryClient();
  const submit = vi.fn().mockResolvedValue({ outcome: 'pending' });
  const render = (balance: typeof advancedFixtures.shippingRefundBalance.before) => act(async () => root.render(
    <QueryClientProvider client={client}><AdvancedRefundForm
      projection={{ ...fixture, dimensions: { ...fixture.dimensions, refund: { ...fixture.dimensions.refund, ...balance } } }}
      captureId="synthetic-capture" unitNames={{}} fullRemainingMinor="1050" allowPartial allowFull
      locale="en" port={{ submit, recover: vi.fn() }} /></QueryClientProvider>,
  ));
  try {
    await render(advancedFixtures.shippingRefundBalance.before);
    expect(container.textContent).toContain('Shipping · Remaining refundable 5.00 USD');
    await render(advancedFixtures.shippingRefundBalance.after);
    expect(container.textContent).toContain('Shipping · Remaining refundable 3.75 USD');
    expect(container.textContent).toContain('Shipping tax · Remaining refundable 0.95 USD');
    const price = container.querySelector<HTMLInputElement>('input[name="shipping"]')!;
    const tax = container.querySelector<HTMLInputElement>('input[name="shippingTax"]')!;
    const confirm = container.querySelector<HTMLButtonElement>('button[type=submit]')!;
    price.value = '3.76';
    await act(async () => confirm.click());
    expect(submit).not.toHaveBeenCalled();
    price.value = '1.25';
    tax.value = '0.05';
    await act(async () => confirm.click());
    expect(submit.mock.calls[0][0].command.allocations).toEqual([
      { kind: 'SHIPPING', amountMinor: '125' }, { kind: 'SHIPPING_TAX', amountMinor: '5' },
    ]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    container.remove();
  }
});

it('selects only Core-eligible shipment units and reuses the operation after a lost response', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const [digital, physical] = fixture.units;
  const projection = { ...fixture, units: [digital, { ...physical, eligibility: { ...physical.eligibility, allocateShipment: true } }] };
  const submit = vi.fn().mockRejectedValue(new Error('Lost synthetic response'));
  const recover = vi.fn().mockResolvedValue('accepted');
  try {
    await act(async () => root.render(<AdvancedFulfillmentActions projection={projection} locale="en" unitNames={{}}
      allowed={['allocateShipment']} port={{ submit, recover }} onChanged={vi.fn()} />));
    const checkboxes = [...container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    expect(checkboxes.map(node => node.value)).toEqual([physical.unitId]);
    await act(async () => {
      checkboxes[0].click();
      container.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    });
    expect(submit.mock.calls[0][0].unitIds).toEqual([physical.unitId]);
    await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
    expect(recover).toHaveBeenCalledExactlyOnceWith(submit.mock.calls[0][0]);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it('dispatches one package and requires a status refresh after an uncertain response', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const send = vi.spyOn(advancedApi, 'sendShipmentAction').mockRejectedValue(new Error('Lost response'));
  const refresh = vi.fn().mockResolvedValue(true);
  const draw = (status: string, funded = true) => act(async () => root.render(
    <AdvancedShipmentActions orderId="order" shipment={{ id: 'package-1', status }} funded={funded} locale="en" refresh={refresh} />,
  ));
  const button = (label: string) => Array.from(container.querySelectorAll('button')).find(item => item.textContent === label);
  try {
    await draw('PENDING', false);
    expect(button('Dispatch shipment')).toBeUndefined();
    await draw('PENDING');
    await act(async () => button('Dispatch shipment')!.click());
    container.querySelector<HTMLInputElement>('[name="carrier"]')!.value = 'Fixture carrier';
    container.querySelector<HTMLInputElement>('[name="tracking"]')!.value = 'FIXTURE-1';
    await act(async () => button('Confirm · Dispatch shipment')!.click());
    expect(send).toHaveBeenCalledExactlyOnceWith('order', 'package-1', { action: 'dispatch', carrier: 'Fixture carrier', trackingNumber: 'FIXTURE-1' });
    expect(button('Dispatch shipment')).toBeUndefined();
    await draw('SHIPPED');
    await act(async () => button('Refresh shipment status')!.click());
    expect(button('Dispatch shipment')).toBeUndefined();
    expect(button('Cancel shipment')).toBeUndefined();
    await act(async () => button('Mark shipment delivered')!.click());
    send.mockResolvedValue(undefined);
    await act(async () => button('Confirm · Mark shipment delivered')!.click());
    expect(send).toHaveBeenLastCalledWith('order', 'package-1', { action: 'deliver' });
    expect(refresh).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    send.mockRestore();
  }
});
