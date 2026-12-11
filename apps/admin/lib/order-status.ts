/**
 * What statuses the orders list is read over, as the orders page offers it.
 *
 * The page's figures group statuses: its "completed" figure counts completed and delivered orders
 * alike, and its "to ship" figure counts the paid and the processing ones. The status menu and the
 * figures themselves choose from these same groups, so a figure and the list it filters are always
 * the same orders — the list is asked for under exactly the statuses the figure counts.
 */

export interface OrderStatusChoice {
  id: 'all' | 'unpaid' | 'unshipped' | 'processing' | 'completed' | 'cancelled'
  /** Where the name is looked up, and what it is when the dictionary has no such line. */
  labelKey: string
  fallback: string
  /** The statuses the choice reads. Null for every order. */
  statuses: readonly string[] | null
}

export const ORDER_STATUS_CHOICES: readonly OrderStatusChoice[] = [
  { id: 'all', labelKey: 'merchant.pages.allStatuses', fallback: '全部状态', statuses: null },
  { id: 'unpaid', labelKey: 'merchant.pages.statUnpaid', fallback: '待支付', statuses: ['PENDING'] },
  { id: 'unshipped', labelKey: 'merchant.pages.statUnshipped', fallback: '待发货', statuses: ['PAID', 'PROCESSING'] },
  // A part of "to ship", for a merchant who wants the paid ones left out.
  { id: 'processing', labelKey: 'merchant.pages.processing', fallback: '处理中', statuses: ['PROCESSING'] },
  { id: 'completed', labelKey: 'merchant.pages.statCompleted', fallback: '已完成', statuses: ['COMPLETED', 'DELIVERED'] },
  { id: 'cancelled', labelKey: 'merchant.pages.statCancelled', fallback: '已取消', statuses: ['CANCELLED'] },
]

export type OrderStatusFilter = OrderStatusChoice['id']

/** The figures of the page, in the order they are drawn; each chooses one of the choices above. */
export const ORDER_STATUS_CARDS: readonly OrderStatusFilter[] = ['all', 'unpaid', 'unshipped', 'completed', 'cancelled']

const choiceOf = (id: string): OrderStatusChoice | undefined => ORDER_STATUS_CHOICES.find((choice) => choice.id === id)

/** The statuses a figure counts: the ones its choice reads. Empty for every order. */
export function statusesOf(filter: OrderStatusFilter): readonly string[] {
  return choiceOf(filter)?.statuses ?? []
}

/** The query a list is read with for a choice of statuses: none for every order. */
export function statusQuery(filter: OrderStatusFilter): { statuses?: string } {
  const statuses = statusesOf(filter)
  return statuses.length ? { statuses: statuses.join(',') } : {}
}

/** A status choice as the menu hands it back; anything else is every order. */
export function statusFilterOf(value: string): OrderStatusFilter {
  return choiceOf(value)?.id ?? 'all'
}
