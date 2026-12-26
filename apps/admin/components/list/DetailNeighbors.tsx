import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';

type Neighbors = {
  position: number | null;
  total: number;
  previousId: string | null;
  nextId: string | null;
};

export function DetailNeighbors({ label, previousLabel, nextLabel, neighbors, hrefFor }: {
  label: string;
  previousLabel: string;
  nextLabel: string;
  neighbors?: Neighbors;
  hrefFor: (id: string) => string;
}) {
  const links = [
    { key: 'previous', id: neighbors?.previousId, label: previousLabel, Icon: ChevronLeft },
    { key: 'next', id: neighbors?.nextId, label: nextLabel, Icon: ChevronRight },
  ];
  return (
    <nav aria-label={label} className="flex items-center gap-1">
      <span className="mr-1 font-mono text-xs text-faint">
        {neighbors ? (neighbors.position ?? '—') + ' / ' + neighbors.total : '— / —'}
      </span>
      {links.map(({ key, id, label: linkLabel, Icon }) => id
        ? <Button key={key} asChild variant="outline" size="icon" className="size-7">
            <Link href={hrefFor(id)} aria-label={linkLabel}><Icon aria-hidden="true" className="size-3" /></Link>
          </Button>
        : <Button key={key} type="button" disabled variant="outline" size="icon" className="size-7" aria-label={linkLabel}>
            <Icon aria-hidden="true" className="size-3" />
          </Button>)}
    </nav>
  );
}
