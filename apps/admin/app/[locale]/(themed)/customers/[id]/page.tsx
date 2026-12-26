'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import { useLocale, useT } from 'shared/src/i18n/react';
import { formatStoreTimestamp } from 'shared/store-time';
import { useStoreDate } from '@/lib/store-time';
import { useUser, useUpdateUser, useCustomerNeighbors } from '@/lib/hooks/use-api';
import { usersApi, unwrapApiResponse } from '@/lib/api';
import { customerListQuery, customerOrdersUrl } from '@/lib/customer-list-state';
import { useSavedListUrl } from '@/lib/hooks/use-list-state';
import { shippingAddressText } from '@/lib/order-detail';
import { formatCurrency } from '@/lib/utils';
import { resolveApiErrorMessage } from '@/lib/error-utils';
import { CustomerActions, CustomerStatus, DeleteCustomerDialog } from '@/components/customers/customer-actions';
import { CopyButton } from '@/components/orders/CopyButton';
import { DetailNeighbors } from '@/components/list/DetailNeighbors';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

export default function CustomerDetailPage() {
  const id = useParams().id as string, router = useRouter(), t = useT(), locale = useLocale(), { timezone } = useStoreDate();
  const text = (key: string, values?: Record<string, string | number>) => t('merchant.customers.workspace.' + key, values);
  const { data: customer, isLoading, error, refetch } = useUser(id), update = useUpdateUser();
  const renameTrigger = useRef<HTMLButtonElement>(null);
  const { url: listUrl, ready: listReady } = useSavedListUrl(locale, 'customers');
  const neighbors = useCustomerNeighbors(id, customerListQuery(listUrl), listReady);
  const [reset, setReset] = useState<{ id: string; link: string } | null>(null), [generating, setGenerating] = useState(false), [actionError, setActionError] = useState('');
  const [deleting, setDeleting] = useState(false), [rename, setRename] = useState(false), [name, setName] = useState('');
  useEffect(() => { setReset(null); setActionError(''); setRename(false); setDeleting(false); }, [id]);
  const back = <Link href={listUrl} className="text-muted-foreground hover:underline">{text('back')}</Link>;
  if (isLoading) return <p role="status">{t('merchant.customers.detail.loading')}</p>;
  if (error || !customer) return <div role="alert" className="space-y-3"><p>{error ? resolveApiErrorMessage(error, t) : t('merchant.customers.detail.customerNotFound')}</p><Button variant="outline" onClick={() => refetch()}>{t('merchant.customers.detail.retry')}</Button><div>{back}</div></div>;
  const timestamp = (value: string | null) => value ? formatStoreTimestamp(value, timezone) : text('none');
  const resetLink = reset?.id === id ? reset.link : '';
  const address = customer.latestShippingAddress ? shippingAddressText(customer.latestShippingAddress) : '';
  const panel = 'overflow-hidden rounded-lg border border-border', heading = 'border-b border-border px-4 py-3 text-[13px] font-semibold';
  const ordersUrl = customerOrdersUrl(locale, customer);
  const toggle = async () => { try { await update.mutateAsync({ id, data: { isActive: true } }); } catch { /* The mutation reports mapped errors. */ } };
  const language = customer.locale ? new Intl.DisplayNames([locale], { type: 'language' }).of(customer.locale) ?? customer.locale : text('none');
  const paymentLabel = (value: string) => value === 'PAID' ? t('merchant.orders.paid') : value === 'REFUNDED' ? t('merchant.orders.refunded') : t('merchant.orders.list.unpaid');
  return <section className="mx-auto min-w-0 max-w-[760px] [&:not(:first-child)]:mt-6">
    <header className="sticky top-0 z-30 space-y-2.5 border-b border-border bg-ground px-4 pb-3.5 pt-4 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-2">{back}
        <DetailNeighbors label={text('navigation')} previousLabel={text('previousCustomer')}
          nextLabel={text('nextCustomer')} neighbors={listReady ? neighbors.data : undefined}
          hrefFor={neighbor => '/' + locale + '/customers/' + neighbor} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="flex min-w-0 flex-wrap items-center gap-2.5"><span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border bg-raised text-xs text-muted-foreground">{customer.username.slice(0, 1).toUpperCase()}</span><h1 className="break-all text-[22px] font-semibold tracking-[-0.02em]">{customer.username}</h1><span className="rounded-md border border-border px-2 py-0.5 text-xs"><CustomerStatus active={customer.isActive} /></span></div><div className="flex gap-2"><CustomerActions customer={customer} detail onDelete={() => setDeleting(true)} /><Button variant="outline" size="sm" disabled={generating} onClick={async () => { setGenerating(true); setReset(null); setActionError(''); try { const result = unwrapApiResponse(await usersApi.generateResetLink(id)); setReset({ id, link: result.link }); } catch (caught) { setActionError(resolveApiErrorMessage(caught, t)); } finally { setGenerating(false); } }}>{text('generateLink')}</Button></div></div>
      <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-muted-foreground"><span className="break-all">{customer.email}</span><span>{text('registeredTime', { time: timestamp(customer.createdAt) })}</span><span className="text-faint">{text('timezone', { timezone })}</span></div>
    </header>
    <div className="space-y-5 px-4 pb-16 pt-6 sm:px-8">
      {actionError && <p role="alert" className="text-destructive">{actionError}</p>}
      {listReady && neighbors.error && <p role="alert">{resolveApiErrorMessage(neighbors.error, t)}</p>}
      {!customer.isActive && <section aria-label={text('inactive')} className="flex flex-wrap items-center gap-2.5 rounded-lg border border-border bg-raised px-4 py-3"><p className="flex-[1_1_320px] leading-relaxed text-muted-foreground">{text('inactiveNotice')}</p><Button size="sm" disabled={update.isPending} onClick={toggle}>{text('enable')}</Button></section>}
      {resetLink && <section aria-label={text('resetLink')} className="space-y-2.5 rounded-lg border border-border px-4 py-3.5"><div className="flex justify-between gap-2"><h2 className="font-medium">{text('linkGenerated')}</h2><Button variant="ghost" size="icon" className="size-6" aria-label={text('close')} onClick={() => setReset(null)}><X aria-hidden="true" className="size-3" /></Button></div><div className="flex flex-wrap items-start gap-2"><Input aria-label={text('resetLink')} readOnly value={resetLink} className="h-8 min-w-0 flex-[1_1_200px] bg-raised font-mono text-xs" /><CopyButton value={resetLink} name={text('copyLink')} label={text('copyLink')} variant="default" buttonClassName="h-8 px-3 text-[13px]" /></div><p className="text-xs leading-relaxed text-muted-foreground">{text('linkNote')}</p></section>}
      <section aria-label={text('summary')} className="grid grid-cols-1 overflow-hidden rounded-lg border border-border divide-y divide-border sm:grid-cols-3 sm:divide-x sm:divide-y-0">{[[text('orders'), customer.orderCount], [text('paidSummary'), formatCurrency(customer.paidTotal, customer.currency)], [text('lastOrder'), timestamp(customer.lastOrderAt)]].map(([label, value], index) => <div key={label} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3.5 sm:block sm:space-y-1.5"><p className="text-xs text-muted-foreground">{label}</p><p className={index === 2 ? 'text-[15px] font-medium tabular-nums' : 'break-words font-mono text-xl font-medium'}>{value}</p></div>)}</section>
      <section aria-labelledby="customer-orders" className={panel}><div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3"><h2 id="customer-orders" className="font-semibold">{text('orderSection')}</h2><Link className="text-muted-foreground underline underline-offset-4" href={ordersUrl}>{text('allOrders', { count: customer.orderCount })}</Link></div>
        {customer.recentOrders.length ? <><div className="hidden sm:block"><table className="w-full text-left text-[13px]"><thead className="bg-raised text-xs text-faint"><tr>{['order', 'status', 'payment', 'amount', 'placed'].map(key => <th key={key} scope="col" className="px-4 py-2.5 font-medium">{t('merchant.orders.list.' + key)}</th>)}</tr></thead><tbody>{customer.recentOrders.map(order => <tr key={order.id} className="cursor-pointer border-t border-border hover:bg-active" onClick={event => { if (!(event.target as HTMLElement).closest('a,button')) router.push('/' + locale + '/orders/' + order.id); }}><td className="max-w-[150px] px-4 py-2.5"><Link href={'/' + locale + '/orders/' + order.id} className="block truncate font-mono text-xs hover:underline" title={order.orderNumber}>{order.orderNumber}</Link></td><td className="px-4 py-2.5">{t('merchant.orders.' + order.status.toLowerCase())}</td><td className="px-4 py-2.5">{paymentLabel(order.paymentStatus)}</td><td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs">{formatCurrency(order.totalAmount, order.currency)}</td><td className="px-4 py-2.5 text-xs tabular-nums text-muted-foreground">{timestamp(order.createdAt)}</td></tr>)}</tbody></table></div><div className="divide-y divide-border sm:hidden">{customer.recentOrders.map(order => <article key={order.id} className="space-y-2 p-4"><Link href={'/' + locale + '/orders/' + order.id} className="break-all font-mono text-xs underline">{order.orderNumber}</Link><p className="flex flex-wrap justify-between gap-2">{t('merchant.orders.' + order.status.toLowerCase())} · {paymentLabel(order.paymentStatus)}<span className="font-mono">{formatCurrency(order.totalAmount, order.currency)}</span></p><p className="text-xs text-muted-foreground">{timestamp(order.createdAt)}</p></article>)}</div></> : <p className="px-4 py-3.5 text-muted-foreground">{text('noOrders')}</p>}
        <p className="border-t border-border px-4 py-2.5 text-xs text-faint">{text('recentNote')}</p>
      </section>
      <section aria-labelledby="customer-info" className={panel}><h2 id="customer-info" className={heading}>{text('info')}</h2><dl className="px-4 py-1">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2.5"><dt className="w-24 text-muted-foreground">{text('name')}</dt><dd className="min-w-0 flex-[1_1_200px] break-words">{customer.username}</dd><Button ref={renameTrigger} variant="outline" size="sm" className="h-[26px] px-2 text-xs" onClick={() => { setName(customer.username); setRename(true); }}>{text('modify')}</Button></div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border py-2.5"><dt className="w-24 text-muted-foreground">{text('email')}</dt><dd className="min-w-0 flex-[1_1_200px] break-all">{customer.email}<span className="ml-2 text-xs text-faint">{text(customer.emailVerified ? 'verified' : 'unverified')}</span></dd><CopyButton value={customer.email} name={text('copyEmail')} label={t('merchant.orders.detailView.copy')} /></div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-b border-border py-2.5"><dt className="w-24 text-muted-foreground">{text('language')}</dt><dd className="flex-[1_1_200px]">{language}</dd></div>
        <div className="flex flex-wrap gap-x-4 gap-y-1 py-2.5"><dt className="w-24 text-muted-foreground">{text('address')}</dt><dd className="min-w-0 flex-[1_1_240px]">{address ? <><address className="whitespace-pre-line break-words not-italic leading-relaxed">{address}</address><Link href={'/' + locale + '/orders/' + customer.latestShippingAddress!.orderId} className="break-all font-mono text-xs text-faint hover:underline">{text('fromOrder', { id: customer.latestShippingAddress!.orderNumber })}</Link></> : text('none')}</dd>{address && <CopyButton value={address} name={t('merchant.orders.detailView.copyAddressAccessible')} label={t('merchant.orders.detailView.copyAddress')} />}</div>
      </dl></section>
    </div>
    <DeleteCustomerDialog customer={deleting ? customer : null} onClose={() => setDeleting(false)} onDeleted={() => router.push(listUrl)} />
    <Dialog open={rename} onOpenChange={open => { if (!update.isPending) setRename(open); }}><DialogContent onCloseAutoFocus={event => { event.preventDefault(); renameTrigger.current?.focus(); }} showCloseButton={false} overlayClassName="bg-overlay/30" className="top-[160px] max-w-[calc(100vw-32px)] translate-y-0 rounded-xl p-5 sm:max-w-[420px]"><DialogHeader><DialogTitle className="text-[15px]">{text('rename')}</DialogTitle></DialogHeader><form onSubmit={async event => { event.preventDefault(); try { await update.mutateAsync({ id, data: { username: name.trim() } }); setRename(false); } catch { /* Preserve the edited name and show the mapped mutation error. */ } }}><label className="block space-y-1.5">{text('name')}<Input value={name} onChange={event => setName(event.target.value)} required maxLength={100} /></label><DialogDescription className="mt-1.5 text-xs">{text('renameNote')}</DialogDescription><DialogFooter className="mt-4"><Button type="button" variant="outline" disabled={update.isPending} onClick={() => setRename(false)}>{t('merchant.customers.cancel')}</Button><Button type="submit" disabled={update.isPending || !name.trim() || name.trim() === customer.username}>{t('common.actions.save')}</Button></DialogFooter></form></DialogContent></Dialog>
  </section>;
}
