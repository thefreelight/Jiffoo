import { GuestRecoveryEntry } from '@/components/guest-recovery-entry';
import { requireLocale } from '@/lib/catalog';

export default async function GuestOrderEntry({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<{ purpose?: string }> }) {
  const { locale } = await requireLocale((await params).locale);
  return <main className="mx-auto max-w-xl p-6"><GuestRecoveryEntry locale={locale} purpose={(await searchParams).purpose === 'claim' ? 'claim' : 'recover'} /></main>;
}
