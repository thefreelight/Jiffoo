'use client';
import { useT } from 'shared/src/i18n/react';
import { PaginationBar, type ListCopy } from '@/components/list';

export function Pagination({ page, size, total, busy, onChange }: { page: number; size: number; total: number | null; busy?: boolean; onChange: (page: number, size: number) => void }) {
  const t = useT(), c = (key: string, values?: Record<string, string | number>) => t(`merchant.notificationView.${key}`, values);
  const copy: ListCopy = (key, values) => {
    if (key === 'perPageAfter') return '';
    if (key === 'perPage' || key === 'perPageBefore') return c('pageSize');
    return c(key === 'pageLabel' ? 'page' : key, values);
  };
  return <PaginationBar page={page} pageSize={size} total={total} busy={busy} sticky={false}
    copy={copy} summary={c('total', { total: total ?? '—' })}
    onPage={next => onChange(next, size)} onPageSize={next => onChange(1, next)} />;
}
