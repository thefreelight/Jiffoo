type Plugin = { slug: string; uninstalled?: boolean; deletedAt?: string | null };
type Page<T> = { items: T[]; total?: number };

export function installedSummary<T extends Plugin>(page?: Page<T>, allowed?: readonly string[]) {
  const scope = allowed && new Set(allowed);
  const items = (page?.items ?? []).filter(
    item => !item.deletedAt && !item.uninstalled && (!scope || scope.has(item.slug))
  );
  // A managed catalog cannot expose totals outside its entitlement.
  const total = page && !scope && page.items.length === items.length &&
    typeof page.total === 'number' && Number.isSafeInteger(page.total) && page.total >= items.length
      ? page.total : items.length;
  return { items, total: page ? total : undefined };
}
