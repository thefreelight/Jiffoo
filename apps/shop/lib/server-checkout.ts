import 'server-only';
import { cache } from 'react';
import { cookies } from 'next/headers';
import { ACCESS_COOKIE } from './auth-contract';
import { serverCoreResponse, shopApi } from './core-transport';
import { GUEST_ACCESS_COOKIE, GUEST_SESSION_COOKIE, guestCookie } from './guest-contract';
import { withAvailability } from './availability-boundary';
import type { Cart, Order } from './checkout-types';
import type { PageResult } from './catalog';
import { CoreHttpError, coreAuthRejection, coreNotFound } from './core-errors';
import { canReadOrderPaymentChannels, matchOrderPaymentChannels } from './order-payment-channels';

async function readCustomerData<T>(path: string, signal?: AbortSignal): Promise<T | null> {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  if (!token) return null;
  const response = await serverCoreResponse(path, signal ? { signal } : undefined);
  if (await coreAuthRejection(response) || await coreNotFound(response)) return null;
  if (!response.ok) throw new CoreHttpError(response.status);
  return ((await response.json()) as { data: T }).data;
}

export function customerData<T>(path: string, signal?: AbortSignal): Promise<T | null> {
  return withAvailability(() => readCustomerData<T>(path, signal));
}

const readCustomerCart = cache(() => readCustomerData<Cart>('/cart'));
export const customerCart = () => withAvailability(readCustomerCart);
async function guestData<T>(path: string): Promise<T | null> {
  const jar = await cookies();
  const proof = [GUEST_SESSION_COOKIE, ...(path === '/cart' ? [] : [GUEST_ACCESS_COOKIE])]
    .map(name => guestCookie(name, jar.get(name)?.value)).filter(Boolean).join('; ');
  if (!proof) return null;
  const response = await shopApi(path, undefined, { headers: { Cookie: proof } });
  if ([401, 403, 404].includes(response.status)) return null;
  if (!response.ok) throw new CoreHttpError(response.status);
  return ((await response.json()) as { data: T }).data;
}
const readGuestCart = cache(() => guestData<Cart>('/cart'));
export const guestCart = () => withAvailability(readGuestCart);
export const guestOrder = (id: string) => withAvailability(() => guestData<Order>(`/orders/${encodeURIComponent(id)}/guest`));
export const guestOrderProgress = (id: string) => withAvailability(() => guestData<unknown>(`/orders/${encodeURIComponent(id)}/guest/advanced`));
export const customerOrder = (id: string, signal?: AbortSignal) => customerData<Order>(`/orders/${encodeURIComponent(id)}`, signal);
export async function orderPaymentChoices(order: Order, guest = false) {
  if (!canReadOrderPaymentChannels(order)) return;
  const path = `/payments/orders/${encodeURIComponent(order.id)}/channels`;
  const data = await (guest ? withAvailability(() => guestData<unknown>(path)) : customerData<unknown>(path));
  return matchOrderPaymentChannels(order, data);
}
export const customerOrders = (page: number, status?: Order['status']) => {
  const query = new URLSearchParams({ page: String(page), limit: '10' });
  if (status) query.set('status', status);
  return customerData<PageResult<Order>>(`/orders?${query}`);
};
