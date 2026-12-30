'use client';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

export function Choice({ id, label, value, options, onChange, className, prefix = false }: {
  id?: string; label: string; value: string; options: { value: string; label: string }[];
  onChange: (value: string) => void; className?: string; prefix?: boolean;
}) {
  return <Select value={JSON.stringify(value)} onValueChange={encoded => onChange(JSON.parse(encoded))}>
    <SelectTrigger id={id} aria-label={label} className={cn('w-auto min-w-0 gap-2 bg-raised', className)}>
      {prefix && <span className="shrink-0 text-faint">{label}</span>}<SelectValue />
    </SelectTrigger>
    <SelectContent className="max-w-[calc(100vw-32px)]">
      {options.map(option => <SelectItem key={option.value} value={JSON.stringify(option.value)}>{option.label}</SelectItem>)}
    </SelectContent>
  </Select>;
}
