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

export function providerRefundBody(command: OrderRefundCommand, currency: string) {
  const common = { mode: command.mode, captureId: command.captureId, currency, reason: command.reason };
  if (command.mode === 'FULL') return common;
  const allocations = command.allocations.map(({ amountMinor, ...allocation }) => ({ ...allocation, amount: amountMinor }));
  return { ...common, allocations, amount: allocations.reduce((sum, line) => sum + BigInt(line.amount), BigInt(0)).toString() };
}

export async function sendAdvancedProviderRefund(id: string, currency: string, command: OrderRefundCommand, key: string, requestId?: string) {
  if (requestId) return ordersApi.providerRefundRequest(id, requestId);
  return unwrapApiResponse(await apiClient.post<{ request: RefundRequest }>(
    `${orderPath(id)}/refund-requests`, providerRefundBody(command, currency), { headers: { 'Idempotency-Key': key } },
  ));
}
