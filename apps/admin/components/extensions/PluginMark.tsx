import {
  Bell, Boxes, CreditCard, Fingerprint, Network, PackageCheck, Puzzle, Receipt, Truck,
  type LucideIcon,
} from 'lucide-react';

const marks = new Map<string, [LucideIcon, string]>([
  ['payment', [CreditCard, 'bg-emerald-700 text-emerald-50']],
  ['shipping', [Truck, 'bg-blue-700 text-blue-50']],
  ['tax', [Receipt, 'bg-slate-700 text-slate-50']],
  ['fulfillment', [PackageCheck, 'bg-orange-700 text-orange-50']],
  ['notification', [Bell, 'bg-rose-700 text-rose-50']],
  ['identity', [Fingerprint, 'bg-violet-700 text-violet-50']],
  ['integration', [Boxes, 'bg-teal-700 text-teal-50']],
  ['attribution', [Network, 'bg-indigo-700 text-indigo-50']],
]);

export function PluginMark({ kind, compact = false }: { kind?: string; compact?: boolean }) {
  const [Icon, tone] = marks.get(kind ?? '') ?? [Puzzle, 'border border-border bg-raised text-muted-foreground'];
  return (
    <span aria-hidden="true" className={`grid shrink-0 place-items-center rounded-lg ${compact ? 'size-9' : 'size-11'} ${tone}`}>
      <Icon size={compact ? 20 : 24} strokeWidth={1.8} />
    </span>
  );
}
