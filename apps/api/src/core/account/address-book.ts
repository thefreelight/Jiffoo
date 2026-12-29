import type { CustomerAddress } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/config/database';
import { ApiError } from '@/utils/api-errors';

const value = (max: number) => z.string().trim().min(1).max(max);
export const addressInput = z.object({
  label: value(80).nullable().optional(),
  firstName: value(100), lastName: value(100), phone: value(40).nullable().optional(),
  addressLine1: value(180), addressLine2: value(180).nullable().optional(),
  city: value(120), state: value(120).nullable().optional(), postalCode: value(30).nullable().optional(),
  country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/),
}).strict();
export type AddressInput = z.infer<typeof addressInput>;
type AccountTransaction = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Operation =
  | { type: 'create'; data: AddressInput }
  | { type: 'update'; id: string; data: Partial<AddressInput> }
  | { type: 'default' | 'remove'; id: string };

export class AddressBookPrecondition extends Error {}

function present(owner: { revision: bigint; addresses: CustomerAddress[] } | null) {
  return {
    revision: String(owner?.revision ?? 0n),
    defaultAddressId: owner?.addresses.find(address => address.isDefault)?.id ?? null,
    items: (owner?.addresses ?? []).map(({ userId: _owner, version, ...address }) => ({ ...address, version: String(version) })),
  };
}

const sorted = { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } as const;
const list = async (tx: Pick<AccountTransaction, 'customerAddressBook'>, userId: string) =>
  present(await tx.customerAddressBook.findUnique({ where: { userId }, include: { addresses: { orderBy: [...sorted.orderBy] } } }));

export async function lockActiveCustomer(tx: Pick<AccountTransaction, '$queryRaw'>, userId: string) {
  const users = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM public.users WHERE id = ${userId} AND role = 'USER' AND "isActive" AND "closedAt" IS NULL FOR UPDATE`;
  if (!users.length) throw new ApiError('NOT_FOUND');
}

export class AddressBookService {
  static list(userId: string) { return list(prisma, userId); }

  static async write(userId: string, expected: string, operation: Operation) {
    return prisma.$transaction(async tx => {
      await lockActiveCustomer(tx, userId);
      const book = await tx.customerAddressBook.findUnique({ where: { userId } });
      if (String(book?.revision ?? 0n) !== expected) throw new AddressBookPrecondition();
      if (operation.type === 'create') {
        if (!book) await tx.customerAddressBook.create({ data: { userId } });
        const { firstName, lastName, country, city, addressLine1 } = operation.data;
        await tx.customerAddress.create({ data: { ...operation.data, firstName, lastName, country, city, addressLine1, userId } });
      } else {
        const row = await tx.customerAddress.findFirst({ where: { id: operation.id, userId } });
        if (!row) throw new ApiError('NOT_FOUND');
        if (operation.type === 'remove') {
          await tx.customerAddress.delete({ where: { id: row.id } });
        } else if (operation.type === 'default') {
          if (row.isDefault) return list(tx, userId);
          await tx.customerAddress.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } });
          await tx.customerAddress.update({ where: { id: row.id }, data: { isDefault: true } });
        } else if (operation.type === 'update') {
          await tx.customerAddress.update({ where: { id: row.id }, data: { ...operation.data, version: { increment: 1 } } });
        }
      }
      await tx.customerAddressBook.update({ where: { userId }, data: { revision: { increment: 1 } } });
      return list(tx, userId);
    });
  }

  static async resolveForQuote(tx: Pick<AccountTransaction, 'customerAddress'>, userId: string, id: string, version: string) {
    const address = await tx.customerAddress.findFirst({ where: { id, userId } });
    if (!address) throw new ApiError('NOT_FOUND');
    if (String(address.version) !== version) throw new ApiError('QUOTE_CHANGED');
    return {
      firstName: address.firstName, lastName: address.lastName, phone: address.phone ?? undefined,
      addressLine1: address.addressLine1, addressLine2: address.addressLine2 ?? undefined,
      city: address.city, state: address.state ?? undefined, postalCode: address.postalCode ?? undefined, country: address.country,
    };
  }

  static async close(tx: Pick<AccountTransaction, 'customerAddressBook'>, userId: string) {
    await tx.customerAddressBook.deleteMany({ where: { userId } });
  }
}
