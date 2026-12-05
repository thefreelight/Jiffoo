/**
 * Product modules own the tables that hang off a shopper account. A module
 * registers how a shopper's own rows are erased; self-service account deletion
 * runs every registered statement in the same D1 batch as the account
 * tombstone, so a failed purge rolls the whole deletion back instead of
 * leaving an account that is gone but whose data is not.
 */
export type ShopperAccountPurge = (
  env: { DB: D1Database },
  userId: string,
) => Promise<D1PreparedStatement[]>;

const purges: ShopperAccountPurge[] = [];

export function registerShopperAccountPurge(purge: ShopperAccountPurge): () => void {
  purges.push(purge);
  return () => {
    const index = purges.indexOf(purge);
    if (index >= 0) purges.splice(index, 1);
  };
}

export async function shopperAccountPurgeStatements(
  env: { DB: D1Database },
  userId: string,
): Promise<D1PreparedStatement[]> {
  const statements: D1PreparedStatement[] = [];
  for (const purge of purges) statements.push(...(await purge(env, userId)));
  return statements;
}
