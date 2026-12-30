'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export function useCompactList(minTableWidth = 680) {
  const contentRef = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);

  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;

    // The available width also changes when the navigation rail expands.
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) setCompact(entry.contentRect.width < minTableWidth);
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [minTableWidth]);

  return { contentRef, compact };
}

export function TableViewport({ label, pinnedEnd, children }: { label: string; pinnedEnd?: boolean; children: ReactNode }) {
  return <div data-slot="admin-table-viewport" role="region" aria-label={label} tabIndex={0} className={cn(
    'min-w-0 overflow-x-auto focus-visible:outline-offset-[-2px]',
    pinnedEnd && 'scroll-pr-14',
  )}>{children}</div>;
}
