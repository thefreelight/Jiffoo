import type { prisma } from '@/config/database';

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export async function assignGuestOrder(tx: Pick<Tx, 'order'>, orderId: string, userId: string, claimedAt: Date) {
  await tx.order.update({ where: { id: orderId }, data: { userId, claimedAt } });
}
