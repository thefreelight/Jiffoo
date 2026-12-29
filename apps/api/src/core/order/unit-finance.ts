import { randomUUID } from 'node:crypto';
import type { Prisma, FulfillmentUnitKind } from '@prisma/client';
import { ApiError } from '@/utils/api-errors';
import { emitEvent } from '@/infra/events/emit';
import type { prisma } from '@/config/database';

/** Assign one indivisible amount across stable ordinals without floating point arithmetic. */
export function distributeMinor(total: bigint, capacities: readonly bigint[]): bigint[] {
  const sum = capacities.reduce((value, next) => value + next, 0n);
  if (total < 0n || capacities.some(value => value < 0n) || (sum === 0n && total !== 0n)) throw new ApiError('QUOTE_CHANGED');
  if (!sum) return capacities.map(() => 0n);
  const remainder = capacities.map((value, ordinal) => ({ ordinal, part: total * value / sum, tail: total * value % sum }));
  const missing = Number(total - remainder.reduce((value, row) => value + row.part, 0n));
  const order = [...remainder].sort((a, b) => a.tail === b.tail ? a.ordinal - b.ordinal : a.tail > b.tail ? -1 : 1);
  for (let index = 0; index < missing; index++) order[index]!.part++;
  return remainder.map(row => row.part);
}

export function originalUnits(input: {
  quantity: number;
  grossMinor: number;
  discounts: bigint[];
  taxMinor: number;
  taxInclusive: boolean;
  kind: FulfillmentUnitKind;
  funded: boolean;
}): Omit<Prisma.FulfillmentUnitCreateManyInput, 'orderId' | 'orderItemId'>[] {
  const grossMinor = BigInt(input.grossMinor);
  const net = input.discounts.map(discount => grossMinor - discount);
  if (net.length !== input.quantity) throw new ApiError('QUOTE_CHANGED');
  const tax = distributeMinor(BigInt(input.taxMinor), net);
  return net.map((value, index) => {
    const itemTaxMinor = tax[index]!;
    const merchandiseNetMinor = value - (input.taxInclusive ? itemTaxMinor : 0n);
    if (merchandiseNetMinor < 0n) throw new ApiError('QUOTE_CHANGED');
    return { id: randomUUID(), ordinal: index + 1, kind: input.kind, grossMinor,
      discountMinor: input.discounts[index]!, itemTaxMinor, merchandiseNetMinor,
      status: input.funded ? 'READY' : 'WAITING_FUNDS' };
  });
}

export async function publishOrderFunding(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], orderId: string, currency: string, captureId: string | null,
) {
  const units = await tx.fulfillmentUnit.findMany({
    where: { orderId }, orderBy: [{ orderItemId: 'asc' }, { ordinal: 'asc' }],
    select: { id: true, orderItemId: true, ordinal: true, grossMinor: true, discountMinor: true, merchandiseNetMinor: true, itemTaxMinor: true },
  });
  if (!units.length) return; // Historical orders have no per-unit facts.
  await tx.fulfillmentUnit.updateMany({
    where: { orderId, status: 'WAITING_FUNDS' }, data: { status: 'READY', revision: { increment: 1 } },
  });
  await emitEvent(tx, 'order.funding_ready', 1, orderId, { orderId, currency,
    funding: captureId ? 'CAPTURED' : 'NOT_REQUIRED', captureId, units: units.map(({ id, orderItemId, ordinal, ...money }) => ({
      unitId: id, orderItemId, ordinal, grossMinor: String(money.grossMinor), discountMinor: String(money.discountMinor),
      merchandiseNetMinor: String(money.merchandiseNetMinor), itemTaxMinor: String(money.itemTaxMinor),
    })) });
}
