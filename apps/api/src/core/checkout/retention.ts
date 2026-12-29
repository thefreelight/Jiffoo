import type { prisma } from '@/config/database';
type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

export async function invalidateCustomerQuotes(tx: Pick<Tx, 'checkoutQuote' | 'checkoutQuotePayload'>, customerId: string) {
  await tx.checkoutQuote.updateMany({
    where: { customerId, order: null, invalidatedAt: null },
    data: { invalidatedAt: new Date() },
  });
  await tx.checkoutQuotePayload.deleteMany({ where: { quote: { customerId, order: null } } });
}
