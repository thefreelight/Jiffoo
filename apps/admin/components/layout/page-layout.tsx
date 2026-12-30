import type { ReactNode, Ref } from 'react';
import { cn } from '@/lib/utils';

export const adminListColumn = 'mx-auto w-full min-w-0 max-w-[1120px]';
export const adminOperationsColumn = `${adminListColumn} px-4 sm:px-8`;
export const adminFormColumn = 'mx-auto w-full min-w-0 max-w-[760px] px-4 sm:px-8';

type PageHeaderProps = {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  headingRef?: Ref<HTMLHeadingElement>;
  headingTabIndex?: number;
};

export function PageHeader({ title, description, actions, headingRef, headingTabIndex }: PageHeaderProps) {
  return <header data-slot="admin-page-header" className={cn('flex min-w-0 flex-wrap justify-between gap-3', description ? 'items-start' : 'items-center')}>
    <div className="min-w-0 space-y-1 break-words">
      <h1 ref={headingRef} tabIndex={headingTabIndex}>{title}</h1>
      {description && <p className="text-muted-foreground">{description}</p>}
    </div>
    {actions && <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2">{actions}</div>}
  </header>;
}

export function EditorPageHeader({ navigation, ...props }: PageHeaderProps & { navigation?: ReactNode }) {
  return <div data-slot="admin-editor-header" className="sticky top-0 z-30 border-b border-border bg-ground">
    <div className={`${adminFormColumn} pb-4 pt-16 group-has-[[data-admin-framed-banner]]/admin-content:pt-5 min-[769px]:pt-5`}>
      <PageHeader {...props} />
    </div>
    {navigation}
  </div>;
}

export function AdminListPage({ children, contentRef }: { children: ReactNode; contentRef?: Ref<HTMLElement> }) {
  return <section ref={contentRef} data-slot="admin-list-page" className={`${adminListColumn} flex min-h-[calc(100dvh-72px)] flex-col gap-4 [&:not(:first-child)]:mt-6`}>
    {children}
  </section>;
}
