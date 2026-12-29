import { ApiError } from '@/utils/api-errors';
import type { Prisma, Order } from '@prisma/client';

type State = Pick<Order, 'id' | 'status' | 'paymentStatus'>;
type ReadState = State & Partial<Pick<Order, 'advancedOrderVersion' | 'unpaidExpiresAt' | 'cancelReason'>>;
export type OrderStateClient = {
  order: {
    findUnique(args: { where: { id: string } }): Promise<ReadState | null>;
    updateMany(args: { where: State; data: Prisma.OrderUpdateManyMutationInput }): Promise<{ count: number }>;
  };
};

/** Compare and set the state read by the caller, without changing its transaction. */
export async function writeOrderState(tx: OrderStateClient, order: State, data: Prisma.OrderUpdateManyMutationInput): Promise<number> {
  const written = await tx.order.updateMany({
    where: { id: order.id, status: order.status, paymentStatus: order.paymentStatus },
    data,
  });
  return written.count;
}

export async function rereadOrder(tx: OrderStateClient, orderId: string): Promise<ReadState> {
  const fresh = await tx.order.findUnique({ where: { id: orderId } });
  if (!fresh) throw new ApiError('NOT_FOUND');
  return fresh;
}
