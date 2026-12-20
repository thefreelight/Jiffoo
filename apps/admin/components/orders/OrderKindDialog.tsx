'use client'

/**
 * Sets what an order is for the store's figures: a gift, a test, or a sale
 * again. The dialog says what the change does before it is made — the order
 * itself is not touched; the sales figures, and a commission of it that has
 * not been paid out yet, are — and takes a note for the record.
 */

import { useEffect, useState } from 'react'
import { AlertTriangle, FlaskConical, Gift, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useT } from 'shared/src/i18n/react'
import { useSetOrderKind } from '@/lib/hooks/use-api'
import { KIND_ACTION_LINES, keepsKindDialogOpen } from '@/lib/order-kind'
import type { Order, OrderKind } from '@/lib/types'
import { cn } from '@/lib/utils'

interface OrderKindDialogProps {
  /** The order, and the kind it is to be given. Nothing while the dialog is closed. */
  target: { order: Pick<Order, 'id' | 'paymentStatus'>; kind: OrderKind } | null
  onOpenChange: (open: boolean) => void
}

const TILE: Record<OrderKind, { icon: typeof Gift; className: string }> = {
  gift: { icon: Gift, className: 'bg-violet-50 text-violet-600' },
  test: { icon: FlaskConical, className: 'bg-amber-50 text-amber-600' },
  normal: { icon: Undo2, className: 'bg-slate-100 text-slate-600' },
}

export function OrderKindDialog({ target, onOpenChange }: OrderKindDialogProps) {
  const t = useT()
  const setOrderKind = useSetOrderKind()
  const [note, setNote] = useState('')

  const getText = (key: string, fallback: string): string => {
    if (!t) return fallback
    const translated = t(key)
    return translated === key ? fallback : translated
  }

  // A note belongs to the change it was written for; the next one starts blank.
  useEffect(() => {
    if (!target) setNote('')
  }, [target])

  const kind = target?.kind ?? null
  const line = kind ? KIND_ACTION_LINES[kind] : null
  const marking = kind === 'gift' || kind === 'test'
  const payment = String(target?.order.paymentStatus ?? '').toUpperCase()
  const paid = payment === 'PAID' || payment === 'PARTIALLY_REFUNDED'
  const kindPresetPrefix = kind === 'gift' ? 'Gift' : kind === 'test' ? 'Test' : kind === 'normal' ? 'Normal' : null
  const kindNotePresets = kindPresetPrefix
    ? Array.from({ length: 4 }, (_, index) => {
        const key = `merchant.orders.kind.notePresets${kindPresetPrefix}${index + 1}`
        const text = getText(key, '')
        return text ? { key, text } : null
      }).filter((entry): entry is { key: string; text: string } => entry !== null)
    : []

  const confirm = async () => {
    if (!target) return
    const written = note.trim()
    try {
      await setOrderKind.mutateAsync({ id: target.order.id, data: { kind: target.kind, ...(written ? { note: written } : {}) } })
      onOpenChange(false)
    } catch (error) {
      // The toast is the mutation hook's. A refusal from the core is its answer for this order:
      // the dialog steps aside, and the page shows the message beside the order. A request that
      // got no answer keeps the dialog, to be sent again.
      if (!keepsKindDialogOpen(error)) onOpenChange(false)
    }
  }

  const Icon = kind ? TILE[kind].icon : Gift

  return (
    <Dialog open={target != null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[480px] rounded-[2rem] border border-gray-100 bg-white p-0 overflow-hidden">
        {line && kind && (
          <>
            <DialogHeader className="p-8 pb-6 border-b border-gray-50">
              <div className="flex items-center gap-4">
                <div className={cn('flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl', TILE[kind].className)}>
                  <Icon className="h-6 w-6" />
                </div>
                <DialogTitle className="text-lg font-semibold text-slate-900" data-testid="order-kind-dialog-title">
                  {getText(line.titleKey, line.titleFallback)}
                </DialogTitle>
              </div>
              <DialogDescription className="mt-4 text-sm leading-6 text-slate-600">
                {marking
                  ? getText('merchant.orders.kind.markBody', '订单还是订单：付款、状态、发货都不变。它会从销售额里拿出来、在旁边单独列出；这单如果还有没结算的佣金，会撤回。')
                  : getText('merchant.orders.kind.unmarkBody', '这单从现在起重新算进销售额。标记时撤回的佣金不会恢复。')}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4 p-6">
              {marking && !paid && (
                <div className="flex items-start gap-3 rounded-xl bg-amber-50 p-3 text-xs leading-5 text-amber-800">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{getText('merchant.orders.kind.unpaidNote', '这单还没付款，现在本来就不在销售额里；标记之后，付了款也不会算进去。')}</span>
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor="order-kind-note" className="text-sm font-medium text-slate-700">
                  {getText('merchant.orders.kind.note', '备注（选填）')}
                </Label>
                <Input
                  id="order-kind-note"
                  value={note}
                  maxLength={500}
                  onChange={(event) => setNote(event.target.value)}
                  placeholder={getText('merchant.orders.kind.notePlaceholder', '例如：给博主寄的测评样机')}
                  className="h-10 rounded-xl border-gray-200"
                />
                {kindNotePresets.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5" data-testid="order-kind-note-presets">
                    <span className="w-full text-xs text-slate-400">
                      {getText('merchant.orders.kind.notePresetsLabel', '常用备注')}
                    </span>
                    {kindNotePresets.map((preset) => (
                      <button
                        key={preset.key}
                        type="button"
                        data-testid="order-kind-note-preset"
                        aria-pressed={note === preset.text}
                        className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-left text-xs text-slate-700 transition-colors hover:border-blue-300 hover:bg-blue-50 hover:text-blue-800 aria-pressed:border-blue-500 aria-pressed:bg-blue-50 aria-pressed:text-blue-800"
                        onClick={() => setNote(preset.text)}
                      >
                        {preset.text}
                      </button>
                    ))}
                  </div>
                ) : null}
                <p className="text-xs text-slate-400">{getText('merchant.orders.kind.noteHint', '跟这次改动一起留档，只有后台能看到。')}</p>
              </div>
            </div>

            <DialogFooter className="flex-row justify-end gap-3 border-t border-gray-50 p-6">
              <Button
                variant="outline"
                className="h-10 rounded-xl border-gray-200"
                onClick={() => onOpenChange(false)}
                disabled={setOrderKind.isPending}
              >
                {getText('merchant.orders.cancel', '取消')}
              </Button>
              <Button
                className="h-10 rounded-xl bg-blue-600 hover:bg-blue-700"
                onClick={() => void confirm()}
                disabled={setOrderKind.isPending}
                data-testid="order-kind-confirm"
              >
                {getText('merchant.orders.kind.confirm', '确认')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
