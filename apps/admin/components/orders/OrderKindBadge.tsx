/**
 * What an order is for the store's figures, on its row: a gift or a test wears
 * a mark; a sale wears nothing, as it is what an order is unless it is marked.
 */

import { KIND_LINES } from '@/lib/order-kind'
import type { OrderKind } from '@/lib/types'
import { cn } from '@/lib/utils'

type GetText = (key: string, fallback: string) => string

const PILL: Record<'gift' | 'test', string> = {
  gift: 'bg-violet-50 text-violet-600',
  test: 'bg-amber-50 text-amber-700',
}

export function OrderKindBadge({ kind, getText, className }: { kind: OrderKind | null; getText: GetText; className?: string }) {
  if (kind !== 'gift' && kind !== 'test') return null
  return (
    <span
      data-testid={`order-kind-${kind}`}
      className={cn('inline-flex items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-semibold', PILL[kind], className)}
    >
      {getText(KIND_LINES[kind].nameKey, KIND_LINES[kind].fallback)}
    </span>
  )
}
