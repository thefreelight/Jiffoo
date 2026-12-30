import { advancedOrderProjection, shipmentDispatchCommand, unitExecutionHistory, type OrderRefundCommand } from 'shared/src/advanced-orders';
import { useQuery } from '@tanstack/react-query';
import { apiClient, unwrapApiResponse, ordersApi } from '@/lib/api';
import { advancedOrderKey } from './order-query-keys';
import type { RefundRequest } from './refund-contract';

const orderPath = (id: string) => `/admin/orders/${encodeURIComponent(id)}`;

export async function loadAdvancedOrder(id: string, signal: AbortSignal) {
  const projection = advancedOrderProjection.parse(unwrapApiResponse(await apiClient.get<unknown>(`${orderPath(id)}/advanced`, { signal })));
  if (projection.orderId !== id) throw new Error('Unexpected order projection identity');
  return projection;
}

export function useAdvancedOrder(id: string, enabled: boolean) {
  return useQuery({ queryKey: advancedOrderKey(id), queryFn: ({ signal }) => loadAdvancedOrder(id, signal), enabled, retry: false });
}

export async function sendFulfillmentAction(id: string, attempt: {
  action: 'start' | 'retry' | 'allocateShipment'; unitIds: readonly string[]; key: string;
}) {
  const headers = { 'Idempotency-Key': attempt.key };
  if (attempt.action === 'allocateShipment') {
    return unwrapApiResponse(await apiClient.post<unknown>(`${orderPath(id)}/shipments`, { unitIds: attempt.unitIds }, { headers }));
  }
  if (attempt.unitIds.length !== 1) throw new Error('A fulfillment execution targets one unit');
  return unwrapApiResponse(await apiClient.post<unknown>(`${orderPath(id)}/units/${encodeURIComponent(attempt.unitIds[0])}/executions`, undefined, { headers }));
}

export type ShipmentCommand = { action: 'dispatch'; carrier: string; trackingNumber: string } | { action: 'deliver' | 'cancel' };

export async function sendShipmentAction(orderId: string, shipmentId: string, command: ShipmentCommand) {
  const path = `${orderPath(orderId)}/shipments/${encodeURIComponent(shipmentId)}/${command.action}`;
  const body = command.action === 'dispatch'
    ? shipmentDispatchCommand.parse({ carrier: command.carrier, trackingNumber: command.trackingNumber })
    : undefined;
  return unwrapApiResponse(await apiClient.post<unknown>(path, body));
}

export const orderExecutionHistoryKey = (orderId: string) => ['order-execution-history', orderId];

export async function readExecutionHistory(orderId: string, unitId: string, signal: AbortSignal) {
  const result = unitExecutionHistory.parse(unwrapApiResponse(await apiClient.get<unknown>(
    `${orderPath(orderId)}/units/${encodeURIComponent(unitId)}/executions`, { signal },
  )));
  if (result.unitId !== unitId) throw new Error('Unexpected execution history identity');
  return result;
}

export function refundCommandBody(command: OrderRefundCommand, currency: string) {
  const common = { mode: command.mode, captureId: command.captureId, currency, reason: command.reason };
  if (command.mode === 'FULL') return common;
  const allocations = command.allocations.map(({ amountMinor, ...allocation }) => ({ ...allocation, amount: amountMinor }));
  return { ...common, allocations, amount: allocations.reduce((sum, line) => sum + BigInt(line.amount), BigInt(0)).toString() };
}

export async function sendAdvancedProviderRefund(id: string, currency: string, command: OrderRefundCommand, key: string, requestId?: string) {
  if (requestId) return ordersApi.providerRefundRequest(id, requestId);
  return unwrapApiResponse(await apiClient.post<{ request: RefundRequest }>(
    `${orderPath(id)}/refund-requests`, refundCommandBody(command, currency), { headers: { 'Idempotency-Key': key } },
  ));
}

type OfflineRefundReference = Readonly<{ reference: string; referenceNamespace: string }>;
type OfflineRefundResult = {
  refund: {
    id: string; orderId: string; captureId: string; currency: string; reference: string;
    amount: string; origin: 'OFFLINE_RECORDED'; status: 'COMPLETED'; mode: 'PARTIAL' | 'FULL';
  };
  replayed: boolean;
};

export async function sendAdvancedOfflineRefund(id: string, currency: string, command: OrderRefundCommand,
  key: string, reference: OfflineRefundReference) {
  const body = refundCommandBody(command, currency);
  const result = unwrapApiResponse(await apiClient.post<OfflineRefundResult>(
    `${orderPath(id)}/refunds`, { ...body, reference: reference.reference, referenceNamespace: reference.referenceNamespace },
    { headers: { 'Idempotency-Key': key } },
  ));
  const refund = result?.refund;
  if (!refund?.id || refund.orderId !== id || refund.captureId !== command.captureId || refund.currency !== currency
    || refund.reference !== reference.reference || refund.mode !== command.mode
    || refund.origin !== 'OFFLINE_RECORDED' || refund.status !== 'COMPLETED'
    || typeof refund.amount !== 'string' || !/^[1-9][0-9]*$/.test(refund.amount)
    || ('amount' in body && refund.amount !== body.amount)) {
    throw new Error('Unexpected completed offline refund record');
  }
  return refund;
}
